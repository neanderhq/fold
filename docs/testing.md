# Verification

Run `pnpm verify` after [development setup](development.md). This runs type checks,
the original credential-free schema/CSV/origin/recovery unit suites, repository
policy and the production build. A build and the public health route do not
require application credentials.

## CI

- **policy** checks repository metadata/files, runtime pins, immutable Actions,
  read-only permissions and the production verification entry point.
- **app** runs source tests, deployment contract checks and production build.
- **Runtime security** (`production`) builds the real Docker image, scans its
  packages and embedded secrets with checksum-verified Trivy, initializes an
  isolated PostgreSQL service and runs `pnpm test:production`.
- **Dependency audit** audits every committed lockfile, including bundled starter
  examples. **Dependency review** rejects newly introduced known advisories.
- Extended CodeQL and secret scanning complement the tests. Daily dependency and
  production-image checks retain coverage between changes.

The production entry point is also `pnpm test:template`. It exercises the built
app, fictional seeds, owner login, private/public form behavior, persistent edits,
and the browser regression suites. It separately runs the first creator and
anonymous respondent on a newly migrated empty database, then exercises a real
pre-port migration and restart on populated data. CI provisions Chromium and
uses the official Firebase Auth emulator and a fictional managed email API endpoint. Keep the production suite's actual coverage
and its recorded results separate from these instructions.

## Isolated runtime verification

Build `.neander/Dockerfile`, apply `.neander/migrate.mjs` and run the fictional seed
before the smoke suite. `DATABASE_URL` and `NEANDER_TEMPLATE_TEST_DATABASE_URL`
must refer to the same explicitly disposable PostgreSQL database. Set
`NEANDER_TEMPLATE_IMAGE` to the built image and `FOLD_APP_URL` /
`NEANDER_TEMPLATE_TEST_ORIGIN` to its local HTTP origin. Supply unique test-only
`FOLD_APP_SECRET` and `DEMO_PASSWORD`; never reuse live accounts or keys.
See `.github/workflows/check.yml` for executable setup.

Existing builder/foundation/recovery tests remain under `scripts/`. They use
fictional owners or isolated database schemas and clean up only their own records.
The recovery suite uses real native emulator action codes and a loopback managed email inbox. It never sends real email.
The built-app fixture checks the published account-link request's starting key
and HTTPS origin and loads a mounted Preview helper with no published endpoint.
Both paths ask the Auth emulator to issue a redeemable tenant code. The suite
also checks that invalid published bindings and unavailable adapters never
fall back to another credential. Hosted credentials, code issuance and delivery
are verified separately.
Browser screenshots/reports belong in ignored `.cache/` unless deliberately
reviewed, sanitized and committed as the template gallery.

Passing these checks does not certify real email delivery, physical-device
usability, Cloud Run/managed Neon rollout or desktop Neander Publish. Add focused
regressions for changed behavior and investigate scanner findings instead of
suppressing them. Do not replace application checks with boilerplate assertions.

Set `FOLD_FIRST_USE_ARTIFACTS` for optional browser recordings and evidence
captures. In a local environment with Docker unavailable, the same suite may be
run against the freshly built Next standalone server with
`pnpm test:production --standalone`. CI still requires the Docker runtime.

The delivery browser suite measures the response-alert actions in all five
viewport sizes, exercises keyboard and touch activation, and scans both alert
states with axe-core. Set `FOLD_ALERT_ACTION_EVIDENCE` to an ignored output
directory before running the built-runtime suite to save the viewport PNGs,
hit-test measurements, and axe results.

The built-runtime alert suite also checks opt-out against the signed cancellation
fixture. It covers a queued job, an already claimed send, a missing receipt,
legacy direct-send history, and bindings where cancellation is absent, denied or
returns an invalid response. A restart test checks that Fold retries cancellation
under the original key without re-submitting the alert.

## Editor workflow regressions

`scripts/test-editor-browser.cjs` runs against the actual local built app and an
explicitly disposable database. It checks autosave/reload, spaces while typing,
new edits during a pending successful save, an HTTP 503 save/retry fixture,
edits kept across tabs, question picker/duplication/real dragging,
explicit publication and desktop/tablet/mobile layouts. It creates and removes
only its fictional owner. The existing all-field, ownership, iframe, historical
response, filtering/export and mobile suites still run through production checks.

`scripts/test-settings-browser.cjs` covers the workspace settings: every value
is saved, used and private to its owner, and a new password signs out the other
devices.

`scripts/test-work-is-kept-browser.cjs` covers what must never lose text: an
unfinished question, Back, a reload, a lost connection, two windows, an ended
session, a deleted question, and a public form that changes while it is answered.
`scripts/test-response-navigation-browser.cjs` covers the responses table: its
drawer over the pages, search, filters, days in the reader's time zone, deletion
and the link from an email after signing in.

## Form quality and summaries

`scripts/test-product-polish-browser.cjs` exercises starter selection, direct
label/choice editing, all three appearance presets, explicit republication,
inline validation, keyboard star ratings and phone layouts. It creates fictional
owners and removes only their records from the disposable local database.

The suite submits 25 responses to exercise the real PostgreSQL summary query
beyond one page. It verifies weighted ratings, multi-select counts, search/date
filters and owner isolation, then changes a question's wording and scale to check
separate historical summaries and unchanged response snapshots. Unit tests cover
the shared answer rules, preset validation and fresh starter question IDs.

Summary queries aggregate all filtered responses in PostgreSQL. They do not use
the browser's current response page. `FOLD_CAPTURE_DIRECTORY` additionally records
the starter picker, appearance settings and summaries for the template gallery.
