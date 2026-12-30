"use client";

type Credentials = { email: string; password: string };

async function post(action: string, input: object = {}) {
  const response = await fetch(`/api/auth/${action}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
  });
  if (response.ok) return { error: null };
  const body = await response.json();
  return { error: { message: body.error, status: response.status, code: response.status === 400 ? "INVALID_TOKEN" : undefined } };
}

export const authClient = {
  signUp: { email: (input: Credentials & { name: string }) => post("sign-up/email", input) },
  signIn: { email: (input: Credentials) => post("sign-in/email", input) },
  signOut: () => post("sign-out"),
  requestPasswordReset: (input: { email: string }) => post("request-password-reset", input),
  resetPassword: (input: { token: string; newPassword: string }) => post("reset-password", input),
};
