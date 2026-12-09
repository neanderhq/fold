# Application foundation

Fold's Next.js interface uses the installed Neander shadcn 1.0.0 foundation.
The layout loads the foundation tokens through `app/globals.css`. Account entry,
workspace cards, editor dialogs and respondent controls use the local supported
primitives. Fold's own CSS defines product layout and respondent presets.
No domain pack is needed for its forms and responses workflow.

Design path: stock shadcn/ui fallback (Clone Lab user-interface-framework skill).
Building forms has no matching design framework, so the interface renders the
official neutral theme (shadcn-ui/ui `4aaea19d`), the system font at 16px and
Lucide icons. `app/fold.css` overrides the foundation's generated tokens;
`app/globals.css` stays as delivered. Paper and Meadow are opt-in respondent
looks chosen by the form owner; Classic is the stock theme.

A creator's Identity Platform tenant credential is independent of the application
owner ID. Fold stores workspace relationships and a hash of each currently
authorized session in PostgreSQL. Anonymous visitors can only access published
forms and submit their own response. The public database-free health route
remains available during provisioning. Existing response snapshots stay intact.

On the first managed sign-in, an existing owner must enter the previous
password. A successful proof and same-tenant login link the profile and delete
the old credential. Existing workspace and answer IDs stay the same. Historical
null-UID profiles with a forgotten password require a separate verified support
resolution before migration. Legacy reset links do not grant managed access.
Managed accounts use the native recovery flow immediately after linking.

See [local setup](development.md), [isolated verification](testing.md) and
[the builder lifecycle](builder.md).
