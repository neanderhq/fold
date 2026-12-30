"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { authClient } from "@/app/auth-client";
import { messageOf } from "@/lib/api-client";
import { AuthFrame, AuthMessage, PasswordField } from "@/components/house/auth";

const credentials = (form: HTMLFormElement) => {
  const fields = new FormData(form);
  return { email: String(fields.get("email")).trim(), password: String(fields.get("password")), name: String(fields.get("name") ?? "").trim() };
};
const connection = "No connection. Check your internet and try again.";

/** The whole page, at whatever address was asked for. Signing in continues there. */
export function SignInPage() {
  const router = useRouter();
  const [register, setRegister] = useState(false);
  // The page can be typed in before it can sign anyone in.
  const [busy, setBusy] = useState(false), [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const [error, setError] = useState("");
  useEffect(() => { document.title = `${register ? "Create account" : "Sign in"} · Neander Form Builder`; }, [register]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError("");
    const { name, ...rest } = credentials(event.currentTarget);
    try {
      const result = register ? await authClient.signUp.email({ ...rest, name }) : await authClient.signIn.email(rest);
      if (result.error) throw new Error(result.error.message);
      window.location.reload();
    } catch (cause) { setError(cause instanceof TypeError ? connection : messageOf(cause, "You could not be signed in. Please try again.")); setBusy(false); }
  }
  return <AuthFrame title={register ? "Create your account" : "Welcome back"} description={register ? "Your forms and responses are private to you." : "Sign in to your workspace."}
    footer="Forms and responses in one place."
    options={<button type="button" data-action="secondary" disabled={busy} onClick={() => { setRegister(!register); setError(""); }}>{register ? "Sign in instead" : "Create an account"}</button>}>
    <form key={String(register)} data-auth-form="" method="post" onSubmit={submit} aria-busy={busy}>
      {register && <div data-auth-field=""><label htmlFor="name">Your name</label><input id="name" name="name" autoComplete="name" required maxLength={100} /></div>}
      <div data-auth-field=""><label htmlFor="email">Email address</label><input id="email" name="email" type="email" autoComplete="username" required maxLength={254} /></div>
      <PasswordField autoComplete={register ? "new-password" : "current-password"} minLength={10} maxLength={128}>
        {register ? <p data-auth-hint="">At least 10 characters.</p> : <button type="button" data-auth-link="" disabled={busy} onClick={() => router.push("/forgot-password")}>Forgot password?</button>}
      </PasswordField>
      {error && <AuthMessage>{error}</AuthMessage>}
      <button type="submit" data-action="primary" disabled={busy || !ready} aria-busy={busy}>{busy ? "Please wait…" : register ? "Create account" : "Sign in"}</button>
    </form>
  </AuthFrame>;
}

/** Inside a window, after the session ended. */
export function SignInForm({ email, onDone }: { email: string; onDone: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <div data-auth-page="" data-auth-window=""><div data-auth-card=""><form data-auth-form="" method="post" onSubmit={async event => {
    event.preventDefault();
    setBusy(true); setError("");
    const { email: address, password } = credentials(event.currentTarget);
    try {
      const result = await authClient.signIn.email({ email: address, password });
      if (result.error) throw new Error(result.error.message);
      await onDone();
    } catch (cause) { setError(cause instanceof TypeError ? connection : messageOf(cause)); }
    finally { setBusy(false); }
  }}>
    <div data-auth-field=""><label htmlFor="again-email">Email address</label><input id="again-email" name="email" type="email" autoComplete="username" required defaultValue={email} /></div>
    <PasswordField id="again-password" name="password" autoComplete="current-password" autoFocus />
    {error && <AuthMessage>{error}</AuthMessage>}
    <button type="submit" data-action="primary" disabled={busy} aria-busy={busy}>{busy ? "Please wait…" : "Sign in"}</button>
  </form></div></div>;
}
