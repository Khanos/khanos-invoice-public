<div align="center">
  <h1>Khanos Invoice</h1>
  <p>Create invoices in English or Spanish, preview them live on A4, and print or save a PDF from your browser.</p>
  <p>
    <img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-171717?style=flat-square&amp;logo=nextdotjs">
    <img alt="React 19" src="https://img.shields.io/badge/React-19-087EA4?style=flat-square&amp;logo=react&amp;logoColor=white">
    <img alt="TypeScript 5" src="https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&amp;logo=typescript&amp;logoColor=white">
    <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-4169E1?style=flat-square&amp;logo=postgresql&amp;logoColor=white">
    <img alt="Tested on Node.js 24" src="https://img.shields.io/badge/Node.js-24-417E38?style=flat-square&amp;logo=nodedotjs&amp;logoColor=white">
    <img alt="License unspecified" src="https://img.shields.io/badge/license-unspecified-64748B?style=flat-square">
  </p>
  <p><a href="#engineering-highlights">Engineering highlights</a> · <a href="#quick-start">Quick start</a> · <a href="docs/privacy-rollout.md">Deployment checklist</a></p>
</div>

```mermaid
flowchart LR
    Editor[Invoice editor] --> Preview[A4 preview] --> Print[Print / PDF]
    Editor -->|Draft| Tab[Tab storage]
    Editor <-->|Invoices| Actions[Server Actions]
    Editor <-->|Templates| API[Defaults API]
    Actions --> DB[(PostgreSQL)]
    API --> DB
    Google[Google OAuth] --> Auth[NextAuth] -->|Register or reuse account| DB
    classDef browser fill:#e0f2fe,stroke:#0284c7,color:#0c4a6e
    class Editor,Preview,Print,Tab browser
```

## Engineering Highlights

- **Account isolation.** [Authorization checks](src/lib/auth.ts) match the session ID and email to an active database user. [Parameterized queries](src/lib/db.ts) require both invoice ID and owner ID to load, update or delete an invoice.
- **Rounding rules.** The [preview](src/lib/utils.ts) keeps fractional cents. On save, the [server](src/lib/invoiceValidation.ts) rounds each line to cents and recalculates the subtotal, tax and total.
- **Bounded writes.** The [defaults API](src/app/api/user-defaults/route.ts) stops reading requests over 1 MiB before parsing JSON. Both write paths accept 1–100 line items and discard unknown fields.
- **Regression tests.** The [security suite](tests/security.test.mjs) checks cases such as a revoked account, a replacement account with the same email, and a failed draft migration.

## Key Features and Endpoints

| Workflow | How it works |
| --- | --- |
| Sign in | `/login` starts Google sign-in. Verified users register on first access. |
| Edit and export | [The editor](src/app/page.tsx) shows the form and preview together on desktop. Use the browser print dialog to save a PDF. |
| Save and reopen | [Invoice Server Actions](src/app/actions/invoice.ts) list summaries, load full invoices, create, update and delete records. |
| Reuse a template | `GET /api/user-defaults` loads personal defaults. `PUT /api/user-defaults` saves them for the signed-in account. |

## Tech Stack

| Layer | Tools |
| --- | --- |
| Editor | React 19, TypeScript 5, Tailwind CSS 4, react-to-print |
| Server | Next.js 16 App Router, NextAuth 4, Google OAuth, JWT sessions |
| Storage | PostgreSQL via `@vercel/postgres`, JSONB for [invoices and templates](schema.sql) |
| Checks | Node.js test runner, ESLint 10 |

## Quick Start

Use **Node.js 24** and npm. The test runner needs Node.js 22.13 or later, and some locked dependencies require 22.18 or later.

From the repository root, install dependencies and run the tests without credentials.

```bash
npm ci
npm test
```

To run the editor, create a Google OAuth web client and a Postgres database compatible with `@vercel/postgres`.

1. Run `cp .env.example .env.local` and fill in the [environment variables](#configuration-and-deployment) below.
2. Register `http://localhost:3000/api/auth/callback/google` as an authorized redirect URI for the web client.
3. Run [schema.sql](schema.sql) in your database's SQL console. Leave the sample seed statements commented out.
4. Run `npm run dev`, open [localhost:3000](http://localhost:3000) and sign in with Google.

## Available Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the development server |
| `npm test` | Run the security and invoice regression suite |
| `npm run lint` | Check the project with ESLint |
| `npm run build` | Create the production build |
| `npm run start` | Serve the production build |
| `npm audit` | Check dependencies for known vulnerabilities using npm's built-in command |

## Configuration and Deployment

<details>
<summary><strong>Environment variables and credentials</strong></summary>

Copy [the environment template](.env.example) to `.env.local` for development. Keep credentials in private configuration and never commit the populated file.

| Variable | Value |
| --- | --- |
| `GOOGLE_CLIENT_ID` | Google OAuth web client ID |
| `GOOGLE_CLIENT_SECRET` | Secret for the same client |
| `NEXTAUTH_SECRET` | Generate a private secret with `openssl rand -base64 32` |
| `NEXTAUTH_URL` | `http://localhost:3000` locally or the deployment's canonical origin |
| `POSTGRES_URL` | Pooled connection URL for the database initialized with the schema |

The public repository started from a sanitized snapshot with fresh Git history. The schema and examples contain only placeholders. Keep credentials, personal defaults, invoice records and private deployment settings out of Git.

</details>

<details>
<summary><strong>Google registration, deployment checks and sign-in errors</strong></summary>

Anyone with a verified Google email can register within the OAuth audience. For public access, select **External** in [Google Auth Platform](https://support.google.com/cloud/answer/15549945). Google's audience restrictions still apply.

First sign-in creates a standard user with empty form text and no saved invoices. Repeat sign-ins reuse the account by email and preserve its role, invoices and defaults. Disabled accounts stay blocked.

1. Before upgrading, follow the [privacy rollout guide](docs/privacy-rollout.md) to preserve existing templates and drafts.
2. Set `NEXTAUTH_URL` for each deployment. For `https://invoice.example.com`, register `https://invoice.example.com/api/auth/callback/google` as the [Google redirect URI](https://next-auth.js.org/providers/google). Keep redirect URIs for other active installations.
3. Check Google's `callbackUrl` at `/api/auth/providers` on preview and production separately.
4. Sign in twice with a new test account. Save an invoice and defaults, switch accounts and verify both remain private. Disable a signed-in test account and confirm subsequent operations fail.

The tests run TypeScript with simulated authentication, database and browser storage imports. They cover registration, account reuse, revocation, ownership, validation, totals, draft migration and safe logging. Run the deployed checks above before release because the suite never contacts Google or Postgres.

**Access denied** indicates a failed identity check or an inactive account. For **account setup failures**, retry sign-in, then check the database connection and schema if the error persists.

</details>

<details>
<summary><strong>Privacy, draft recovery and server logs</strong></summary>

- Each account starts without another user's data. Personal templates live in the owner's `user_defaults` record. The API derives ownership from the authenticated account and returns successful responses with `Cache-Control: private, no-store`.
- Templates can omit values for the title, invoice number and issue date. Saved invoices require all three. Both paths validate known fields and recalculate totals from line items.
- Unsaved [drafts](src/lib/invoiceDrafts.ts) live in `sessionStorage` under the account ID and expire with the tab. Use **Save invoice** to keep work in Postgres.
- The editor migrates only the signed-in account's email-based legacy draft. A current tab draft takes precedence. The editor removes the old copy only after a successful tab write and ignores unscoped drafts because ownership is unknown.
- Logout clears invoice draft keys, including legacy keys, from accessible local and session storage. Unrelated preferences remain intact.
- [Database error logs](src/lib/serverErrors.ts) retain the operation label and a validated error code or `UNKNOWN`. They exclude raw records, queries and connection messages.

</details>
