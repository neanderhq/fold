# Password recovery

From Fold sign-in choose **Forgot password?** and enter the account address. Fold
returns the same confirmation for known and unknown addresses. For an eligible
account, Identity Platform issues a single-use password action and Neander SES
sends it to the account email. The link opens Fold with the action in a URL
fragment. It is removed from the address bar after the form reads it.

After a successful change, old Fold sessions are invalidated. The owner signs
in again with the new password and sees their existing workspace. An expired,
invalid or reused link asks the owner to request a new one. Address and request
limits protect the recovery flow.

Neander provisions mail automatically. Recovery shows unavailable while the
binding is missing. Pre-port owners link their existing credential on first
managed sign-in before using this recovery flow. For development, use the
[isolated authentication and mail fixtures](testing.md).
