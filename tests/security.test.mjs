import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';

const { TextDecoder, Request, URL, URLSearchParams } = globalThis;

function load(file, mocks, names) {
  let source = stripTypeScriptTypes(fs.readFileSync(path.join(import.meta.dirname, '..', file), 'utf8'));
  source = source.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export /gm, '');
  const context = { console: globalThis.console, process: { env: { NODE_ENV: 'test' } }, ...mocks };
  vm.createContext(context);
  vm.runInContext(source + '\nthis.exports={' + names.join(',') + '};', context, { filename: file });
  return context.exports;
}
const money = load('src/lib/utils.ts', {}, ['calculateTotals', 'cents', 'convertUSDToEUR']);
const validation = load('src/lib/invoiceValidation.ts', money, ['parseInvoiceData', 'isRecordId']);
const fixture = () => ({
  title: 'INVOICE', invoiceNumber: 'DEMO-1', issueDate: '2026-10-02', dueDate: '',
  seller: { name: 'Example Seller', address: 'Example Address', taxId: 'DEMO', email: 'seller@example.com', phone: '', website: '' },
  client: { companyName: 'Example Client', address: '', country: '', email: 'client@example.com', phone: '' },
  lineItems: [{ id: 'item-1', description: 'Example work', amountUSD: 120, amountEUR: 100 }],
  taxRate: 21, exchangeRate: 0.85, subtotalEUR: 999, taxAmountEUR: 999, totalEUR: 999, notes: [],
});

function harness(user, session = { user: { id: 7, email: 'reviewer@example.com' } }) {
  const calls = [];
  const auth = load('src/lib/auth.ts', {
    GoogleProvider: options => options,
    getServerSession: async () => session,
    getUserById: async id => { calls.push(['authorization', id]); return user; },
    getUserByEmail: async () => user,
  }, ['authOptions', 'getCurrentUserId', 'getCurrentUser']);
  const actions = load('src/app/actions/invoice.ts', {
    ...validation,
    getCurrentUserId: auth.getCurrentUserId,
    logServerError: () => {},
    getInvoicesByUser: async id => { calls.push(['list', id]); return []; },
    getInvoiceById: async (id, userId) => { calls.push(['load', id, userId]); return { data: fixture() }; },
    createInvoice: async (userId, data) => { calls.push(['create', userId, data]); return 99; },
    updateInvoice: async (id, userId, data) => { calls.push(['update', id, userId, data]); return true; },
    deleteInvoice: async (id, userId) => { calls.push(['delete', id, userId]); return true; },
  }, ['saveInvoiceAction', 'getInvoicesAction', 'loadInvoiceAction', 'deleteInvoiceAction']);
  const routes = load('src/app/api/user-defaults/route.ts', {
    ...validation,
    TextDecoder,
    getCurrentUser: auth.getCurrentUser,
    getUserDefaultsFromDb: async id => { calls.push(['defaults-read', id]); return fixture(); },
    saveUserDefaults: async (id, data) => { calls.push(['defaults-write', id, data]); return true; },
    mergeWithPlaceholderDefaults: data => data,
    NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200, headers: options?.headers }) },
    logServerError: () => {},
  }, ['GET', 'PUT']);
  return { auth, actions, routes, calls };
}
const request = data => new Request('https://example.com/api/user-defaults', {
  method: 'PUT', body: JSON.stringify(data),
});
const active = { id: 7, email: 'reviewer@example.com', role: 'user', is_active: true };

for (const [label, user, session] of [
  ['inactive', { ...active, is_active: false }],
  ['deleted or database unavailable', null],
  ['reassigned database ID', { ...active, email: 'different@example.com' }],
  ['no session', active, null],
]) {
  test(`all sensitive entry points deny ${label} users`, async () => {
    const { auth, actions, routes, calls } = harness(user, session);
    assert.equal(await auth.getCurrentUserId(), null);
    assert.equal((await actions.saveInvoiceAction(fixture())).success, false);
    assert.equal((await actions.getInvoicesAction()).length, 0);
    assert.equal(await actions.loadInvoiceAction(99), null);
    assert.equal((await actions.deleteInvoiceAction(99)).success, false);
    assert.equal((await routes.GET()).status, 401);
    assert.equal((await routes.PUT(request(fixture()))).status, 401);
    assert.equal(calls.filter(c => c[0] !== 'authorization').length, 0);
  });
}

test('active users retain owner-scoped CRUD and defaults', async () => {
  const { actions, routes, calls } = harness(active);
  assert.equal((await actions.saveInvoiceAction(fixture())).id, 99);
  assert.equal((await actions.saveInvoiceAction(fixture(), 99)).success, true);
  await actions.getInvoicesAction();
  assert.ok(await actions.loadInvoiceAction(99));
  assert.equal((await actions.deleteInvoiceAction(99)).success, true);
  const get = await routes.GET();
  assert.equal(get.status, 200);
  assert.equal(get.headers['Cache-Control'], 'private, no-store');
  assert.equal((await routes.PUT(request(fixture()))).status, 200);
  for (const call of calls.filter(c => c[0] !== 'authorization')) {
    assert.equal(call[['update', 'load', 'delete'].includes(call[0]) ? 2 : 1], 7);
  }
});

test('JWT updates remove revoked identity instead of retaining authorization', async () => {
  const { auth } = harness({ ...active, is_active: false });
  const token = await auth.authOptions.callbacks.jwt({ token: { userId: 7, role: 'user', email: active.email }, trigger: 'update' });
  assert.equal(token.userId, undefined);
  assert.equal(token.role, undefined);
  assert.equal(await auth.authOptions.callbacks.signIn({ user: { email: active.email }, account: { provider: 'google' } }), '/login?error=AccessDenied');
});

function registrationHarness(sql) {
  const db = load('src/lib/db.ts', { sql, logServerError: () => {} }, ['getOrCreateGoogleUser', 'getUserByEmail']);
  const auth = load('src/lib/auth.ts', {
    ...db, GoogleProvider: options => options,
    getServerSession: async () => null, getUserById: async () => null,
  }, ['authOptions']);
  return { ...db, auth: auth.authOptions.callbacks };
}
const googleSignIn = (email = 'new@example.com', profile = { email, email_verified: true }) => ({
  user: { email, name: 'New User' }, account: { provider: 'google' }, profile,
});

test('new verified Google accounts register and receive their own database identity', async () => {
  const calls = [];
  const newUser = { ...active, id: 8, email: 'new@example.com' };
  const { auth } = registrationHarness(async (strings, ...values) => {
    calls.push({ query: strings.join('?'), values });
    return { rows: calls.length === 1 ? [] : [newUser] };
  });
  assert.equal(await auth.signIn(googleSignIn('New@Example.com')), true);
  assert.match(calls[1].query, /INSERT INTO users/);
  assert.match(calls[1].query, /'user', true/);
  assert.match(calls[1].query, /ON CONFLICT \(email\) DO NOTHING/);
  assert.deepEqual(calls[1].values, ['new@example.com', 'New User']);
  const token = await auth.jwt({ token: {}, user: { email: ' New@Example.com ' } });
  assert.equal(token.email, newUser.email);
  assert.deepEqual(calls.at(-1).values, [newUser.email]);
  assert.equal(token.userId, 8);
  assert.equal(token.role, 'user');
  const session = await auth.session({ session: { user: {} }, token });
  assert.equal(session.user.id, 8);
});

test('unverified, missing, mismatched and non-Google identities cannot register', async () => {
  let writes = 0;
  const { auth } = registrationHarness(async () => { writes++; return { rows: [] }; });
  for (const profile of [undefined, {}, { email: 'new@example.com', email_verified: false },
    { email: 'new@example.com', email_verified: 'true' }, { email: 'other@example.com', email_verified: true }]) {
    const input = googleSignIn(); input.profile = profile;
    assert.equal(await auth.signIn(input), '/login?error=AccessDenied');
  }
  const missingEmail = googleSignIn(); missingEmail.user.email = null;
  assert.equal(await auth.signIn(missingEmail), '/login?error=AccessDenied');
  for (const invalid of [' ', 'missing-domain@', 'bad email@example.com', 'x'.repeat(310) + '@example.com']) {
    assert.equal(await auth.signIn(googleSignIn(invalid)), '/login?error=AccessDenied');
  }
  const otherProvider = googleSignIn(); otherProvider.account.provider = 'other';
  assert.equal(await auth.signIn(otherProvider), false);
  assert.equal(writes, 0);
});

test('repeat or concurrent sign-ins reuse existing accounts without changing roles or status', async () => {
  const existing = { ...active, role: 'admin', email: 'New@Example.com' };
  const calls = [];
  const { auth } = registrationHarness(async (strings, ...values) => {
    const query = strings.join('?'); calls.push({ query, values });
    return { rows: calls.length <= 2 || query.includes('INSERT') ? [] : [existing] };
  });
  const outcomes = await Promise.all([auth.signIn(googleSignIn()), auth.signIn(googleSignIn())]);
  assert.deepEqual(outcomes, [true, true]);
  assert.equal(calls.filter(c => c.query.includes('INSERT')).length, 2);
  assert.equal(await auth.signIn(googleSignIn()), true);
  const token = await auth.jwt({ token: { email: 'new@example.com' }, user: { email: 'new@example.com' } });
  assert.equal(token.userId, existing.id);
  assert.equal(token.role, 'admin');
  assert.ok(calls.every(c => !/UPDATE|DELETE/.test(c.query)));
});

test('public registration never reactivates an existing disabled account', async () => {
  const disabled = { ...active, email: 'NEW@example.com', is_active: false };
  const { auth } = registrationHarness(async strings => ({ rows: strings.join('').includes('INSERT') ? [] : [disabled] }));
  assert.equal(await auth.signIn(googleSignIn()), '/login?error=AccessDenied');
});

test('registration database failures return a retryable sign-in error without issuing a session', async () => {
  const { auth } = registrationHarness(async () => { throw new Error('Synthetic database failure'); });
  assert.equal(await auth.signIn(googleSignIn()), '/login?error=RegistrationFailed');
});

test('new accounts retain their own scope across every invoice and defaults operation', async () => {
  const user = { ...active, id: 8, email: 'new@example.com' };
  const { actions, routes, calls } = harness(user, { user: { id: 8, email: user.email } });
  await actions.saveInvoiceAction(fixture());
  await actions.saveInvoiceAction(fixture(), 99);
  await actions.getInvoicesAction();
  await actions.loadInvoiceAction(99);
  await actions.deleteInvoiceAction(99);
  await routes.GET();
  assert.equal((await routes.PUT(request(fixture()))).status, 200);
  assert.deepEqual(calls.filter(([kind]) => kind !== 'authorization').map(([kind]) => kind),
    ['create', 'update', 'list', 'load', 'delete', 'defaults-read', 'defaults-write']);
  for (const call of calls.filter(c => c[0] !== 'authorization')) {
    assert.equal(call[['update', 'load', 'delete'].includes(call[0]) ? 2 : 1], 8);
  }
});

test('validated writes recompute totals and strip unknown nested fields', async () => {
  const data = fixture(); data.privateExtra = 'discard'; data.seller.privateExtra = 'discard';
  const parsed = validation.parseInvoiceData(data);
  assert.equal(parsed.subtotalEUR, 100); assert.equal(parsed.taxAmountEUR, 21); assert.equal(parsed.totalEUR, 121);
  assert.equal(parsed.privateExtra, undefined); assert.equal(parsed.seller.privateExtra, undefined);
  const { actions, calls } = harness(active);
  await actions.saveInvoiceAction(data);
  assert.equal(calls.find(c => c[0] === 'create')[2].totalEUR, 121);
});

for (const [label, mutate] of [
  ['missing seller', d => { delete d.seller; }],
  ['invalid date', d => { d.issueDate = '2026-02-30'; }],
  ['non-text title', d => { d.title = 42; }],
  ['nonfinite amount', d => { d.lineItems[0].amountEUR = Infinity; }],
  ['string amount', d => { d.lineItems[0].amountEUR = '100'; }],
  ['invalid exchange rate', d => { d.exchangeRate = 0; }],
  ['oversized note', d => { d.notes = ['x'.repeat(2001)]; }],
  ['oversized line list', d => { d.lineItems = Array(101).fill(d.lineItems[0]); }],
  ['duplicate item ID', d => { d.lineItems.push({ ...d.lineItems[0] }); }],
  ['wrong optional website type', d => { d.seller.website = {}; }],
]) {
  test(`save and defaults reject ${label} without database writes`, async () => {
    const data = fixture(); mutate(data);
    const { actions, routes, calls } = harness(active);
    assert.equal((await actions.saveInvoiceAction(data)).success, false);
    assert.equal((await routes.PUT(request(data))).status, 400);
    assert.equal(calls.filter(c => c[0] !== 'authorization').length, 0);
  });
}

test('blank title is allowed only on templates', async () => {
  const { actions, routes, calls } = harness(active);
  const data = { ...fixture(), title: ' ' };
  assert.equal((await actions.saveInvoiceAction(data)).success, false);
  assert.equal(calls.filter(c => c[0] !== 'authorization').length, 0);
  assert.equal((await routes.PUT(request(data))).status, 200);
  assert.equal(calls.at(-1)[0], 'defaults-write');
});

test('invalid invoice IDs and malformed JSON are rejected', async () => {
  const { actions, routes, calls } = harness(active);
  for (const id of [0, -1, 1.5, NaN, '99', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal((await actions.saveInvoiceAction(fixture(), id)).success, false);
    assert.equal(await actions.loadInvoiceAction(id), null);
    assert.equal((await actions.deleteInvoiceAction(id)).success, false);
  }
  assert.equal((await routes.PUT(new Request('https://example.com', { method: 'PUT', body: '{' }))).status, 400);
  assert.equal(calls.filter(c => c[0] !== 'authorization').length, 0);
});

test('in-progress drafts can have unfinished fields without weakening server writes', () => {
  const data = fixture(); data.title = ''; data.invoiceNumber = ''; data.issueDate = ''; data.exchangeRate = 0;
  assert.ok(validation.parseInvoiceData(data, true));
  assert.equal(validation.parseInvoiceData(data), null);
});

function storage(entries = {}) {
  const values = new Map(Object.entries(entries));
  return {
    get length() { return values.size; }, key: i => [...values.keys()][i] ?? null,
    getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key),
  };
}
function drafts(local, session) {
  return load('src/lib/invoiceDrafts.ts', { localStorage: local, sessionStorage: session }, ['getInvoiceDraftKey', 'readInvoiceDraft', 'clearInvoiceDrafts']);
}

test('legacy migration preserves the correct account draft without reading another account or unscoped data', () => {
  const local = storage({ 'invoice-data:reviewer@example.com': 'draft-A', 'invoice-data:other@example.com': 'draft-B', 'invoice-data': 'unscoped' });
  const session = storage(); const helpers = drafts(local, session);
  assert.equal(helpers.getInvoiceDraftKey(7), 'invoice-data:7');
  assert.equal(helpers.readInvoiceDraft('invoice-data:7', 'Reviewer@Example.com'), 'draft-A');
  assert.equal(session.getItem('invoice-data:7'), 'draft-A');
  assert.equal(local.getItem('invoice-data:reviewer@example.com'), null);
  assert.equal(local.getItem('invoice-data:other@example.com'), 'draft-B');
  assert.equal(helpers.readInvoiceDraft('invoice-data:8', 'new@example.com'), null);
});

test('failed migration retains the legacy draft and current tab drafts take precedence', () => {
  const local = storage({ 'invoice-data:reviewer@example.com': 'legacy' });
  const session = storage({ 'invoice-data:7': 'current' }); const helpers = drafts(local, session);
  session.setItem = () => { throw new Error('storage disabled'); };
  assert.throws(() => helpers.readInvoiceDraft('invoice-data:7', active.email));
  assert.equal(local.getItem('invoice-data:reviewer@example.com'), 'legacy');
  const session2 = storage({ 'invoice-data:7': 'current' });
  assert.equal(drafts(local, session2).readInvoiceDraft('invoice-data:7', active.email), 'current');
  assert.equal(session2.getItem('invoice-data:7'), 'current');
});

test('logout clears all legacy and tab-local invoice drafts while retaining preferences', () => {
  const local = storage({ 'invoice-data': 'old', 'invoice-data:reviewer@example.com': 'draft', 'invoice-locale': 'es' });
  const session = storage({ 'invoice-data:7': 'draft', 'invoice-data:8': 'other', theme: 'dark' });
  drafts(local, session).clearInvoiceDrafts();
  assert.equal(local.length, 1); assert.equal(local.getItem('invoice-locale'), 'es');
  assert.equal(session.length, 1); assert.equal(session.getItem('theme'), 'dark');
});

test('blocked local storage does not stop clearing accessible session storage', () => {
  const local = { get length() { throw new Error('blocked'); } };
  const session = storage({ 'invoice-data:7': 'draft' });
  assert.doesNotThrow(() => drafts(local, session).clearInvoiceDrafts());
  assert.equal(session.length, 0);
});

test('server error logging excludes raw database details and credentials', () => {
  const logged = [];
  const { logServerError } = load('src/lib/serverErrors.ts', { console: { error: (...args) => logged.push(args) } }, ['logServerError']);
  logServerError('Save failed', { code: '23505', detail: 'private-record', connection: 'private-connection' });
  logServerError('Save failed', { code: 'private-code', message: 'private-message' });
  const output = JSON.stringify(logged);
  assert.ok(output.includes('23505')); assert.ok(output.includes('UNKNOWN')); assert.ok(!output.includes('private-'));
});

test('personal defaults remain database-owned and placeholder examples stay generic', () => {
  const { mergeWithPlaceholderDefaults, getPlaceholderDefaults } = load('src/lib/userDefaults.ts', { generateId: () => 'demo' }, ['mergeWithPlaceholderDefaults', 'getPlaceholderDefaults']);
  const saved = fixture(); saved.seller.address = 'Private database address'; saved.notes = ['Private database note'];
  const merged = mergeWithPlaceholderDefaults(saved);
  assert.equal(merged.seller.address, saved.seller.address); assert.equal(merged.notes[0], saved.notes[0]);
  assert.equal(getPlaceholderDefaults().seller.address, '');
});

test('[REQ-1] preview retains fractions and persisted credits round per line before tax', () => {
  const data = fixture();
  data.lineItems[0].amountEUR = 10.126;
  data.lineItems.push({ ...data.lineItems[0], id: 'credit', amountEUR: -1.004 });
  const preview = money.calculateTotals(data.lineItems, 21, 'preview');
  assert.equal(preview.subtotalEUR, 10.126 - 1.004);
  assert.equal(preview.taxAmountEUR, preview.subtotalEUR * 0.21);
  const saved = validation.parseInvoiceData(data);
  assert.equal(saved.subtotalEUR, 9.13);
  assert.equal(saved.taxAmountEUR, 1.92);
  assert.equal(saved.totalEUR, 11.05);
  assert.equal(money.calculateTotals(saved.lineItems, 0, 'preview').totalEUR, 9.13);
  assert.equal(money.convertUSDToEUR(11, 0.8511), 9.36);
});

test('session refresh cannot inherit a replacement account with the same email', async () => {
  const { auth } = harness({ ...active, id: 8 });
  const { jwt } = auth.authOptions.callbacks;
  const token = await jwt({ token: { userId: 7, role: 'user', email: active.email }, trigger: 'update' });
  assert.equal(token.userId, undefined);
  assert.equal(token.role, undefined);
  assert.equal((await jwt({ token })).userId, undefined);
  assert.equal((await jwt({ token, trigger: 'update' })).userId, undefined);
  assert.equal((await jwt({ token: {}, user: { email: active.email } })).userId, 8);
});

for (const environment of ['development', 'production']) {
  test(`OAuth metadata stays out of ${environment} logs`, () => {
    const output = [];
    const capture = (...args) => output.push(args);
    const { authOptions } = load('src/lib/auth.ts', {
      GoogleProvider: options => options,
      process: { env: { NODE_ENV: environment } },
      console: { error: capture, warn: capture },
    }, ['authOptions']);
    assert.equal(authOptions.debug, false);
    authOptions.logger.error('private', { message: 'private' });
    authOptions.logger.warn('private');
    assert.equal(output.length, 2);
    assert.equal(JSON.stringify(output).includes('private'), false);
  });
}

test('same-account session refresh keeps the ID and uses the current database role', async () => {
  const { auth } = harness(active);
  const token = await auth.authOptions.callbacks.jwt({
    token: { userId: 7, role: 'admin', email: active.email }, trigger: 'update',
  });
  assert.equal(token.userId, 7);
  assert.equal(token.role, 'user');
});

test('authenticated login ignores external callback destinations', async () => {
  const { default: ts } = await import('typescript');
  const source = fs.readFileSync(new URL('../src/app/login/page.tsx', import.meta.url), 'utf8');
  const js = ts.transpileModule(source.replace(/^import .*$/gm, ''), {
    compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const destinations = [];
  const navigate = url => destinations.push(url);
  vm.runInNewContext(js.replace('export default ', '') + '\nLoginContent();', {
    useTranslation: () => ({ t: key => key }),
    useSession: () => ({ status: 'authenticated', data: {} }),
    useRouter: () => ({ push: navigate, replace: navigate }),
    useSearchParams: () => new URLSearchParams({ callbackUrl: 'https://example.org/' }),
    useEffect: effect => effect(),
    React: { createElement: () => null },
  });
  assert.deepEqual(destinations, ['/']);
});

test('oversized defaults are rejected before parsing or persistence', async () => {
  const { routes, calls } = harness(active);
  const data = { ...fixture(), extra: 'x'.repeat(1024 * 1024) };
  assert.equal((await routes.PUT(request(data))).status, 413);
  assert.equal(calls.some(([kind]) => kind === 'defaults-write'), false);
});

test('invoice reads, updates and deletes bind both invoice and owner in SQL', async () => {
  const queries = [];
  const db = load('src/lib/db.ts', {
    sql: async (parts, ...values) => {
      queries.push([parts.join('?'), values]);
      return { rows: [], rowCount: 0 };
    },
  }, ['getInvoiceById', 'updateInvoice', 'deleteInvoice']);
  assert.equal(await db.getInvoiceById(99, 7), null);
  assert.equal(await db.updateInvoice(99, 7, fixture()), false);
  assert.equal(await db.deleteInvoice(99, 7), false);
  assert.equal(queries.length, 3);
  for (const [sql, values] of queries) {
    assert.match(sql, /WHERE id = \? AND user_id = \?/);
    assert.deepEqual(values.slice(-2), [99, 7]);
  }
});

test('all pages block framing and suppress referrer disclosure', async () => {
  const source = fs.readFileSync(new URL('../next.config.ts', import.meta.url), 'utf8');
  const config = vm.runInNewContext(stripTypeScriptTypes(source.replace(/^import .*$/gm, '')
    .replace('export default nextConfig;', 'nextConfig;')));
  const [rule] = await config.headers();
  assert.equal(rule.source, '/:path*');
  const headers = Object.fromEntries(rule.headers.map(({ key, value }) => [key, value]));
  assert.match(headers['Content-Security-Policy'], /frame-ancestors 'none'/);
  assert.equal(headers['X-Frame-Options'], 'DENY');
  assert.equal(headers['Referrer-Policy'], 'no-referrer');
  assert.equal(headers['X-Content-Type-Options'], 'nosniff');
});
