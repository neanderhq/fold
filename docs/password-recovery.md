# Password recovery

From Fold sign-in choose **Forgot password?** and enter the account address. Fold
returns the same confirmation for known and unknown addresses. For an eligible
account, Identity Platform issues a single-use password action and Fold queues it to the account address through Neander’s managed email API. The link opens Fold with the action in a URL
fragment. It is removed from the address bar after the form reads it.

After a successful change, old Fold sessions are invalidated. The owner signs
in again with the new password and sees their existing workspace. An expired,
invalid or reused link asks the owner to request a new one. Address and request
limits protect the recovery flow.

Fold requests the reset code from the provisioned Neander account-link URL with
an audience-bound token from its attached Google workload identity. Requests for
new links are unavailable without the account-link and managed email bindings.
An unconfirmed code issuance does not start a mail job. An unconfirmed mail
submission can resume the same unexpired request. Identity Platform owns action
expiry and redemption. Pre-port owners prove their existing credential on first
managed sign-in before using this recovery flow. For development, use the
[isolated authentication and mail fixtures](testing.md).
