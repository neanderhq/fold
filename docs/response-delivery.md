# Response delivery

An owner can opt into notifications in a published form's **Integrations**.
Fold sends verification to that owner's address when needed. After enablement,
a valid new response can send a private link. The message excludes submitted
answers. Opening the link requires the correct Fold owner session.

Neander supplies the SES sender and configuration. Recent activity distinguishes
provider acceptance, definite rejection and unconfirmed delivery. A definite
rejection can be retried. An unconfirmed attempt may already have been accepted,
so Fold preserves its state and asks the owner to check the inbox. Disabling
alerts cancels pending or definitively rejected work. Work already handed off
may still be delivered.

Google Sheets sync is paused because Neander does not provide a managed
Sheets authorization for Fold. Previous mappings and delivery history remain
visible. Disconnecting removes the mapping and cancels outstanding writes,
while preserving existing Google rows and all Fold responses. Use CSV export
from Responses when a spreadsheet is needed.
