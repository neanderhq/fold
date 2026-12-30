# Response delivery

An owner turns on **Email me new responses** in a form's **Settings**. Emails only
go to the address the owner signs in with, which needs no code. A valid new
response then sends a private link. The message names the form and excludes the
submitted answers. After 20 emails in an hour, one last email says that more
responses are coming in. Opening the link requires the correct Fold owner session.

Neander supplies the managed email API URL and AWS runtime credentials. Fold
saves the request before sending it with a stable key. **Recent emails** shows
**On its way**, **Sent**, **Could not be sent**, **Not sent in time** or **Not sure
if it was sent**. Sent means the SES acknowledgment. **Check again** reads the
saved receipt. If Fold cannot find a receipt for an ambiguous
request, it can submit the same stored request under the same key while the
alert is still enabled and in its submit window.

An explicit **Send again** after a definitive SES rejection creates one
new attempt with the original content. Stale or repeated actions against that
rejection cannot create another attempt. Neander can make one more provider
submission when an acknowledgment is missing. Two accepted submissions can
result in two copies. Disabling alerts stops new sends from Fold. The service
may still send work it already queued. Previous direct sends with unknown
acceptance stay in the history without a managed retry action.

Google Sheets sync is paused because Neander does not provide a managed
Sheets authorization for Fold. Its settings are hidden by `showSheets` in
`components/forms/response-alerts.tsx`; previous mappings and delivery history
are kept. A form that was connected earlier says in its **Settings** that Sheets
is paused, links to the spreadsheet and offers **Disconnect**. Disconnecting removes the mapping and cancels outstanding writes,
while preserving existing Google rows and all Fold responses. Use CSV export
from Responses when a spreadsheet is needed.

Fold retains the connection proof, field mapping, atomic write and retry logic.
The authorization boundary accepts a Google grant from trusted runtime code.
The Neander runtime currently supplies no grant, so setup and writes are paused.
The production test suite verifies the paused build and exercises the retained
logic separately with a fictional grant and disposable PostgreSQL. Bringing
an existing mapping back online requires verifying its destination with the
authorized Neander identity.
