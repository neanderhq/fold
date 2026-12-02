# Password recovery

From Fold sign-in choose **Forgot password?** and enter the account address. Fold
returns the same confirmation for known and unknown addresses. For an eligible
account, Identity Platform issues a single-use password action and Fold queues it to the account address through Neander’s managed email API. The link opens Fold with the action in a URL
fragment. It is removed from the address bar after the form reads it.

After a successful change, old Fold sessions are invalidated. The owner signs
in again with the new password and sees their existing workspace. An expired,
invalid or reused link asks the owner to request a new one. Address and request
limits protect the recovery flow.

Neander provisions the managed email URL when receipt support is enabled. Recovery
shows unavailable while that binding is missing. A lost submission response can
resume the same unexpired request. Identity Platform still owns action expiry. Pre-port owners link their existing credential on first
managed sign-in before using this recovery flow. For development, use the
[isolated authentication and mail fixtures](testing.md).
