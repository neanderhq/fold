"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { authClient } from "@/app/auth-client";
import { AuthFrame, AuthMessage, PasswordField } from "@/components/house/auth";

export function PasswordRecovery({ reset = false, enabled }: { reset?: boolean; enabled: boolean }) {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [ready, setReady] = useState(!reset);
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState("");
  const [error, setError] = useState("");
  const initialized = useRef(false);
  useEffect(() => {
    if (!reset) return;
    function readLink() {
      const query = new URLSearchParams(window.location.search);
      const supplied = new URLSearchParams(window.location.hash.slice(1)).get("token") || query.get("token") || "";
      if (initialized.current && !supplied && !query.has("error")) return;
      initialized.current = true;
      setToken(supplied);
      setInvalid(!supplied || Boolean(query.get("error")));
      setDone(""); setError(""); setReady(true);
      window.history.replaceState(null, "", window.location.pathname);
    }
    readLink();
    window.addEventListener("hashchange", readLink);
    return () => window.removeEventListener("hashchange", readLink);
  }, [reset]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const email = String(fields.get("email") ?? "").trim();
    setBusy(true); setError("");
    try {
      const result = reset
        ? await authClient.resetPassword({ token, newPassword: String(fields.get("password")) })
        : await authClient.requestPasswordReset({ email });
      if (!result.error) { setDone(email || "reset"); setToken(""); }
      else if (reset && result.error.code === "INVALID_TOKEN") { setInvalid(true); setToken(""); }
      else setError(result.error.status === 429 ? "Too many tries. Wait a minute and try again." : result.error.message);
    } catch { setError("No connection. Check your internet and try again."); }
    finally { setBusy(false); }
  }
  const go = (label: string, path: string, action = "primary") => <button type="button" data-action={action} onClick={() => router.push(path)}>{label}</button>;
  const bad = invalid && ready && enabled;
  const [title, description] = done
    ? reset ? ["Password changed", "You were signed out everywhere. Sign in with your new password."] : ["Look for our email", `If ${done} has an account, a link to choose a new password is on its way. It can take a few minutes. Look in your spam folder too.`]
    : bad ? ["This link no longer works", "It was already used or is too old. Ask for a new one."]
    : reset ? ["Choose a new password", "You will sign in again on every device."] : ["Forgot your password?", "Enter your email address and we send you a link to choose a new one."];
  return <AuthFrame title={title} description={description} footer="Forms and responses in one place." options={done && reset ? undefined : go("Back to sign in", "/", "secondary")}>
    {!enabled ? <AuthMessage kind="notice">Passwords can’t be changed by email right now. Please try again later.</AuthMessage>
      : !ready ? <AuthMessage kind="notice">Checking your link…</AuthMessage>
      : done ? reset ? go("Sign in", "/") : null
      : bad ? go("Get a new link", "/forgot-password")
      : <form data-auth-form="" method="post" onSubmit={submit} aria-busy={busy}>
        {reset ? <PasswordField label="New password" autoComplete="new-password" minLength={10} maxLength={128}><p data-auth-hint="">At least 10 characters.</p></PasswordField>
          : <div data-auth-field=""><label htmlFor="email">Email address</label><input id="email" name="email" type="email" autoComplete="email" required maxLength={254} /></div>}
        {error && <AuthMessage>{error}</AuthMessage>}
        <button type="submit" data-action="primary" disabled={busy} aria-busy={busy}>{busy ? "Please wait…" : reset ? "Save new password" : "Send link"}</button>
      </form>}
  </AuthFrame>;
}
