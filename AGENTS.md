# Development guidance

- Read `README.md`, `docs/development.md` and `docs/testing.md` before changes.
- Preserve Fold's single-owner workspace model, server authorization, immutable
  response snapshots, and separate saved and published drafts.
- Run `pnpm verify` and the relevant isolated production/integration checks.
- Keep `.neander/compose.yaml`, Drizzle migrations, fictional seed and native
  runtime inputs in sync. Preserve the public database-free health route and MIT.
- Keep credentials in ignored files. Never commit private records, credentials,
  reset tokens, cookies or raw browser evidence.
- Use isolated disposable PostgreSQL databases and unique local Docker project
  names. Keep development fixtures separate from Neander runtime bindings.
- Manage owner credentials with Neander auth and send through Neander email.
  Keep the app's existing authorization and never link legacy owners by email
  alone. Keep migrations separate from build and app startup.
- Before Next.js changes, read the relevant installed Next.js guide. Keep
  client calls relative and runtime secrets server-side.
- Report local fixtures, native preview, deployment and catalog acceptance
  independently. Use feature branches and preserve required checks.
