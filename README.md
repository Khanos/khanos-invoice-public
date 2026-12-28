# Khanos Invoice

An invoice editor with English/Spanish controls, live A4 preview, browser print/PDF export, Google sign-in, personalized defaults and saved invoices in Postgres.

## Local setup

1. Install Node.js 22.13 or newer (required for the security test runner).
2. Run `npm ci`.
3. Copy `.env.example` to `.env.local` and configure Google OAuth, a strong `NEXTAUTH_SECRET`, the application URL and a Postgres connection. Generate your own secret with `openssl rand -base64 32`.
4. For local development, set `NEXTAUTH_URL` to `http://localhost:3000` and register `http://localhost:3000/api/auth/callback/google` as an authorized redirect URI for the Google OAuth web client.
5. Run `schema.sql` against your own database. Verified Google accounts register automatically on first sign-in; existing disabled accounts remain blocked.
6. Run `npm run dev` and open http://localhost:3000.

Credentials and personal invoice defaults belong in private environment configuration and the database. The committed schema and examples contain placeholder data only.

## Google registration and deployment

Anyone with a verified Google email can sign in if the Google OAuth audience allows it. On first sign-in, the app creates a standard user account. Repeat sign-ins reuse the existing account by email and preserve its role, invoices and defaults. Disabled accounts stay blocked.

1. For public access, select **External** in [Google Auth Platform](https://support.google.com/cloud/answer/15549945). Google’s audience restrictions still apply.
2. Set `NEXTAUTH_URL` to the canonical origin for each deployment. For example, an app at `https://invoice.example.com` needs the [Google redirect URI](https://next-auth.js.org/providers/google) `https://invoice.example.com/api/auth/callback/google`. Keep the redirect URIs for any other active installations.
3. After deploying, open `/api/auth/providers` and check that Google’s `callbackUrl` points to the intended host. Check preview and production separately.
4. Sign in twice with a new test account. Save a sample invoice and defaults, then switch accounts and confirm both remain private. Follow the [rollout checklist](docs/privacy-rollout.md) for revocation and ownership checks.

**Sign-in errors.** An access denial means the identity check failed or the account is inactive. If account setup fails, retry and check the database connection and schema if the problem persists.

## Commands

```bash
npm test
npm run lint
npm run build
npm audit
npm run start
```

The security tests execute TypeScript with synthetic auth/database/storage imports. They check Google registration, account reuse, revoked-user access, owner-scoped operations, bounded write validation, totals, draft migration and safe error logging. They do not call Google or a database; deployed sign-in and database smoke checks remain necessary before release.

## Privacy behavior

- Google registration is public. Each account receives its own identity without copying another account's invoices or defaults.
- New accounts start with empty form text. Personal templates live in that account's private `user_defaults` record and are fetched using the authenticated account ID, with `private, no-store` caching.
- Users can save their own templates even when invoice metadata is blank. Saving an actual invoice still requires its title, number and issue date.
- Each protected operation verifies that the current database user is still active and matches the session identity.
- Invoice/default writes validate known fields and recalculate totals from line items.
- Unsaved drafts live in `sessionStorage`, scoped to the user ID, and expire with the tab. Use **Save invoice** to retain work in the database.
- Logout clears invoice draft keys from both local and session storage, including legacy keys. It leaves unrelated preferences intact.
- An email-scoped legacy draft is moved into the current account's tab storage only after that write succeeds. Unscoped legacy drafts are not loaded because ownership cannot be established.
- Server logs retain operation labels and validated database error codes, not raw records or connection messages.

This public repository starts from a sanitized source snapshot with fresh Git history. Credentials, personal defaults, invoice records and deployment configuration are not included.

See [the privacy rollout guide](docs/privacy-rollout.md) before deploying the app or upgrading an existing installation.
