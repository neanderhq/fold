# Neander Form Builder

Neander Form Builder is a Tally-inspired form builder with a single-owner workspace. Build forms,
share public links or embeds, collect responses and export spreadsheet-safe CSV.
It is an independent application; it is not affiliated with Tally.

Neander Form Builder is also an open-source [Neander](https://neander.ai) template. Selecting it
seeds a normal project with this application and fictional examples. Neander's
normal Publish workflow deploys the app; later edits and republication use that
same workflow. The source is available under MIT. Neander provides the hosted runtime.

## Included

- Neander-managed email/password sign-in and one private workspace per owner.
- Short/long text, email, number, date, single/multiple choice, dropdown, rating
  and consent questions, plus heading/description blocks and draft previews.
- Keyboard-accessible star ratings, choice tiles and inline validation with an
  error summary. Preview and public forms use the same controls and answer rules.
- Multi-page forms with explicit Next and Back controls. Answers stay in place
  while respondents move through the form, and the last page submits them.
- Conditional follow-up questions based on an earlier choice on the same page.
- Blank forms or ready-to-edit feedback, workshop and enquiry starters. Each
  starter creates a private draft with fresh question IDs and no responses.
- Automatic draft saving, explicit publish/republish, unpublish, duplicate, rename,
  archive and restore. Edit labels and choices directly; keep advanced question
  settings out of the way. Add, duplicate and drag blocks, or use arrow buttons.
- Classic, Paper and Meadow appearance presets, reflected in the preview and
  saved with the published form. Classic uses the stock neutral theme. Paper uses Georgia headings; the others use the system font.
- Public forms and iframe embeds; private response lists/details, filtering,
  pagination and CSV export. Ratings and choices have summaries over all filtered
  responses, with historical question versions kept separate. Responses retain
  the schema used at submission.
- PostgreSQL migrations, fictional sample forms/responses and isolated tests.

For large CSV exports, the owner API accepts `batch=1` through `batch=100` on
the export route. Follow each `Link` header with `rel="next"` to download the
remaining responses. Keep the same date and search filters across batches.
- Password recovery and opt-in response alerts through Neander-managed email.
  Opting out stops new alerts and asks Neander to cancel alerts still queued.
  If Neander already claimed an alert or cannot confirm cancellation, the activity
  keeps the last known status. Check send status to reconcile it.
  Google Sheets sync is paused pending managed Sheets authorization. Existing
  mappings and history remain visible, and CSV export still works.

Neander Form Builder's current scope is a single-owner workspace with public respondents. Shared
team workspaces, uploads, payments and branching between pages are outside it.
See [local development](docs/development.md) and [testing](docs/testing.md) for
disposable developer fixtures.

## Deploy

`.neander/compose.yaml` is the normal Neander Publish recipe. It declares managed
PostgreSQL, Identity Platform, SES, the public origin, generated secrets and
separately applied Drizzle migrations. `.neander/Dockerfile` builds the unprivileged
standalone runtime; `/api/health` is public and database-free.

`.neander/template.yaml` owns the library description, screenshots and seed command.
The private Neander publisher verifies the exact source commit and registers its
immutable image digests and public screenshots. Public app CI has no cloud keys
or private publishing tools. Source remains in GitHub; publication does not
expose a live user database or deploy a user application.

[Security reporting and maintenance](SECURITY.md) · [MIT license](LICENSE)
