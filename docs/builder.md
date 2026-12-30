# Fold builder

See [development](development.md) and [testing](testing.md) for setup and verification.

## Build forms

In the code and the API, questions, headings and texts are all called blocks; the screens say questions. Owners can add blocks from the question-type picker, duplicate, edit, delete and drag them, or move them with keyboard-accessible up/down controls. A duplicated block gets a fresh ID and preserves its settings. Every block has a stable UUID; moving or editing preserves it, deleting and adding creates a new one. Supported questions: short text (2,000 characters), long text (10,000), email (254), number (finite decimals with optional minimum/maximum), date (real YYYY-MM-DD calendar dates), single choice, multiple choice, dropdown, integer rating (1 through configurable 2–10), and boolean consent. Heading and description blocks do not accept answers. Question help text, form description, title and confirmation message are editable.

Forms support 1–50 blocks and must contain at least one question. Choice questions need 2–50 unique nonempty options, up to 200 characters each. Block labels, help text, form description and confirmation are capped at 2,000 characters; titles at 200. Request JSON is capped at 256 KiB, including the complete schema or answer object. Invalid IDs, unknown keys, duplicate block IDs, invalid field configuration, mismatched answer types, unlisted choices, duplicate selections and missing required answers are rejected server-side. A draft that is not complete yet is saved separately as unfinished work and never reaches the public form; publishing requires a complete draft and leads to the first open point. Required consent must be true. Optional unanswered fields are stored as empty text, empty multi-selection or false consent.

In any block after the first, turn on **Start a new page here** to split the form before that block. The split moves with its block, and moving that block to the start removes the redundant split. Duplicating a block keeps the copy on the same page. Preview and public forms display page progress and retain answers when going back. Next validates the current page; Submit validates and sends the complete form. Answer state is held while the form is open.

Legacy `{title,question:{id,type:"short_text",label,required}}` JSON remains readable and submittable, including historical snapshots. New multi-block schemas use `{title,blocks:[{id,type,label,required,...}],description?,logoUrl?,confirmation?}`. A later block can include `startsPage: true`. Editing an old form in the builder may upgrade its draft to `blocks`; its live schema changes only upon republish. There is no bulk data rewrite.

### Workspace settings

**Settings** in the side panel has one address per section. *You*: Profile
(name and picture), Password, Notifications and Appearance. *Workspace*: General (company
name, logo and time zone). `PATCH /api/me` saves the name or the picture, `POST
/api/me/password` checks the current password, ends every session and gives
this device a new one. `PATCH /api/workspace` takes `name`, `logo` (a PNG as
base64, up to 128 KB; the browser redraws every picture) and `timeZone`, each
on its own. `GET /api/workspace/logo` answers only its owner, so no public page
shows the logo. Notifications lists the active forms and uses the same switch
as each form's settings. Without a time zone, dates follow each device.

### Form settings and logos

The editor has two halves on the left, **Questions** and **Settings**, each with
its own address, and one live preview on the right that stays as it is between
them. Style, logo, name and texts show in the preview at once, also while a
question is unfinished. **Form** and **Thank-you page** choose what the preview
shows; writing the thank-you message turns to its page. Desktop and Phone change
the width. Edit and Responses are tabs. The bar with the save state, Share and
Publish stays in view, also on a phone, where Questions, Settings and Preview
take turns.

Questions are put in order by their handle, with a mouse or by holding it for a
moment with a finger. The whole question follows, a line shows where it lands,
Escape puts it back and Undo is offered. Move up and Move down do the same from
the keyboard. A question that loses the answer it depends on says so.

A logo is chosen as a file. The browser redraws it as a PNG of up to 128 KB and
`POST /api/forms/:id/logo` keeps it in `form_logos` under its hash. The draft names
that address, so visitors get the picture only once it is published; until then,
and for every other logo of the form, only the owner does. A copied form gets a
copy. Pictures nobody uses are removed a day later, at the next upload.

While a page, a list or an opened response loads, the product's logo stands in
the middle of it with a slow heartbeat (`components/house/loader.tsx`). A public
form shows its own logo there and falls back to the product's. Waits under 140 ms
show nothing, and reduced motion keeps the logo still.

Logos set earlier as an **HTTPS address** keep working and can be replaced or
removed; the API still accepts them. Credential-bearing URLs, other schemes and
custom ports are rejected; the URL is at most 2,048 characters. The browser loads
them with `referrerPolicy="no-referrer"` and the server never fetches them. Their
host can still see visitors' IP addresses, and the picture may become unavailable.

Drafts save after an 800 ms pause, one request at a time, and when the page is
left. Typing goes on during a save; an earlier receipt cannot overwrite newer
text. Every change is also kept on the device until the server has it, so Back, a
reload or a lost connection loses nothing. After a connection or server error the
editor tries again every ten seconds; **Try again** does it at once. When the
session ends, a sign-in window opens over the page and the text is saved after it.

A save names the version it started from (`expectedUpdatedAt`). When someone or
another window has changed the form since, the server answers `409` with the code
`CHANGED_ELSEWHERE` and the editor asks which version to keep. Deleting a question
can be undone, and its options return when its type is changed back.

Desktop/mobile draft previews share the actual form body and confirmation components with public forms. Test submissions run entirely in local React state, never call the submission API and never enter response counts. Preview reflects unsaved changes. While a question is unfinished, the preview shows the last complete version. Copy link and Copy code report success or a visible clipboard-error fallback with selectable text. Copying a link does not publish the form.

### Lifecycle and sharing

Saving a draft does not change the live form; the status then reads **Unpublished changes**. Publish/republish copies a validated saved draft; publishing waits for saving to finish. Successful publication opens the Share dialog with the live link and embed code. Unpublish stops public reads and submissions. The dashboard provides rename (draft only), duplicate (new private draft, no responses), archive and restore. Archive unpublishes and retains all responses; restoring does **not** automatically republish, and the app says so. Archiving or unpublishing a live form asks first. An archived form can be deleted for good with its responses. Existing links can be reused after explicitly publishing again.

Public links are `/f/:id`. The editor provides an iframe snippet with `width="100%"` and an adjustable height of 800px. Only the public form page allows framing (`frame-ancestors *`); all other pages and APIs use `frame-ancestors 'none'` and `X-Frame-Options: DENY`. No CORS exception, auth bypass or weakened private-write Origin check was added. Public iframe submissions work without an owner session. Public pages can be embedded by any site, so only publish content intended to be public. Browser local-network policies can block a remote page framing the localhost preview; the local browser suite grants its test embedding origin local-network permission, not an application permission or production bypass. Verify embedding against your own deployment before relying on it.

Archive, publish/unpublish and anonymous submission lock the same database form row. A submission serialized before archive/unpublish can succeed; one serialized after the state change cannot. Owners retain historical response snapshots and answers after question changes/deletion/reordering, republish, archive and restore.

## Response tools and private API

Every private route checks the actual Better Auth session and the owner's workspace. Mutations additionally require the configured exact trusted Origin and JSON. Responses cannot supply their own schema snapshot. Private editor/response pages independently enforce ownership. Nothing in the sample seed bypasses these checks.

The owner API exposes the following form and response operations:

| Route | Contract |
| --- | --- |
| `POST /api/forms/:id/logo` | `{logo}`, a PNG as base64; answers `{logoUrl}` for the draft |
| `POST /api/forms/:id/rename` | `{title}`; updates draft title only |
| `POST /api/forms/:id/duplicate` | `{}`; returns a new unpublished draft, no responses |
| `POST /api/forms/:id/archive` | `{}`; marks archived and unpublishes atomically |
| `POST /api/forms/:id/restore` | `{}`; restores as unpublished |
| `PATCH /api/forms/:id` | `{draft,expectedUpdatedAt}`; saves a complete draft as `draft`, an incomplete one as `unfinished` |
| `DELETE /api/forms/:id` | Deletes the owned form and its responses |
| `DELETE /api/forms/:id/responses` | `{ids}`; deletes these responses of the owned form |
| `GET /api/forms` | `{records,nextCursor}` with up to 20 summaries containing `id`, draft `title`, `isPublished`, `archived`, `createdAt`, `updatedAt`, and `responseCount`. Optional `status=active` or `status=archived`. Pass `nextCursor` as `after` with the same filter to continue. With `page`, `q` (name) and `state` (`draft`, `changes`, `published`) it answers for the table, with `total` and `counts`. |
| `GET /api/forms/:id` | Full draft and published schema for the owned form |
| `GET /api/forms/:id/responses?page=1&q=...&from=YYYY-MM-DD&to=YYYY-MM-DD` | `{records,total,page,pageSize:20}`; stable descending timestamp/ID ordering |
| `GET /api/forms/:id/responses/:responseId` | Snapshot and typed answers for this exact owned form |
| `GET /api/forms/:id/export?q=...&from=...&to=...` | Owner-only spreadsheet-safe CSV attachment |

Search is case-insensitive literal matching over the answers, not over the questions. `%`, `_` and backslashes are escaped, not wildcards. `choice=<question id>:<answer>` narrows to a chosen answer. Date filters use inclusive calendar days in the time zone named by `tz`, UTC without it; reversed or invalid ranges return 400. The list and the drawer use saved snapshots. The unpaged legacy response API returns an array (up to 1,000 rows); new clients should always use pagination.

**No matching responses** with **Clear filters** appears when responses exist but none match; **No responses yet** only when there are none at all. Search words stay out of the address, because they can be somebody's name.

CSV exports all matching pages, up to 10,000 responses per export. Above that, narrow the date range. CSV uses UTF-8 BOM, CRLF row separators and quoted cells with doubled embedded quotes, preserving newlines and commas. Formula-like prefixes (`=`, `+`, `-`, `@`, including leading whitespace/control characters) and leading tab/CR/LF get an apostrophe prefix. Headers include stable block IDs, and edited historical labels get distinct columns rather than being overwritten. Each row also records its snapshot form title. This deliberately represents numbers as safe quoted spreadsheet text where necessary. No desktop spreadsheet application was executed by the automated checks.

The app's own **Export CSV** uses `headings=questions`: the time first, one column per question under its current wording, and the response ID last. Large exports arrive in parts and are joined into one file. API clients can still use the default full-ID headings, to match questions across exports, or `headings=readable`.

## Fictional template data

`pnpm db:seed` initializes fictional owner/form/response examples in an explicitly
new template database. Supply the deployment-generated `DEMO_PASSWORD`; never
reuse a delivery account. Repeated initialization preserves later user edits.
See the [development guide](development.md) for local environment loading and the
[testing guide](testing.md) for isolated runtime verification.
