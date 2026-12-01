"use client";

import { useEffect, useState } from "react";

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

export function useOwnerSession() {
  const [state, setState] = useState({ data: false, isPending: true, error: false });
  useEffect(() => {
    const abort = new AbortController();
    fetch("/api/auth/get-session", { cache: "no-store", signal: abort.signal }).then(async response => {
      if (!response.ok) throw new Error("Session unavailable.");
      setState({ data: Boolean(await response.json()), isPending: false, error: false });
    }).catch(() => {
      if (!abort.signal.aborted) setState({ data: false, isPending: false, error: true });
    });
    return () => abort.abort();
  }, []);
  return state;
}
