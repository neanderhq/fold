# Response delivery

An owner can opt into notifications in a published form's **Integrations**.
Fold sends verification to that owner's address when needed. After enablement,
a valid new response can send a private link. The message excludes submitted
answers. Opening the link requires the correct Fold owner session.

Neander supplies the managed email API URL and AWS runtime credentials. Fold
saves the request before sending it with a stable key. Activity distinguishes
**Queued**, **Accepted by mail provider**, **Delivery failed**, **Send expired**
and **Send unconfirmed**. Acceptance is the SES acknowledgment. **Check send
status** reads the saved receipt. If Fold cannot find a receipt for an ambiguous
request, it can submit the same stored request under the same key while the
alert is still enabled and in its submit window.

An explicit **Retry delivery** after a definitive SES rejection creates one
new attempt with the original content. Stale or repeated actions against that
rejection cannot create another attempt. Neander can make one more provider
submission when an acknowledgment is missing. Two accepted submissions can
result in two copies. Disabling alerts stops new sends from Fold. The service
may still send work it already queued. Previous direct sends with unknown
acceptance stay in the history without a managed retry action.

Google Sheets sync is paused because Neander does not provide a managed
Sheets authorization for Fold. Previous mappings and delivery history remain
visible. Disconnecting removes the mapping and cancels outstanding writes,
while preserving existing Google rows and all Fold responses. Use CSV export
from Responses when a spreadsheet is needed.

Fold retains the connection proof, field mapping, atomic write and retry logic.
The authorization boundary accepts a Google grant from trusted runtime code.
The Neander runtime currently supplies no grant, so setup and writes are paused.
The production test suite verifies the paused build and exercises the retained
logic separately with a fictional grant and disposable PostgreSQL. Bringing
an existing mapping back online requires verifying its destination with the
authorized Neander identity.
