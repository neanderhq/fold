import { createHash, randomBytes, randomUUID } from "node:crypto";
import { verifyPassword } from "better-auth/crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { NextResponse } from "next/server.js";
import { getDb } from "./db";
import { resolveAuthBaseURL } from "./auth-base-url";
import { account, session, user, workspaces } from "./schema";
import { HttpError } from "./http";
import { identityRequest, tenantAuth } from "./managed-identity";

const sessionLifetime = 7 * 24 * 60 * 60;
const cookieName = "fold.session";
const digest = (token: string) => createHash("sha256").update(token).digest("hex");

function cookieToken(headers: Headers) {
  const parts = (headers.get("cookie") ?? "").split(";").map(cookie => cookie.trim());
  const match = parts.find(value => value.startsWith(cookieName + "="));
  const token = match?.slice(cookieName.length + 1);
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

function cookieOptions(maxAge: number) {
  return { httpOnly: true, sameSite: "lax" as const, path: "/", maxAge,
    secure: new URL(resolveAuthBaseURL()!).protocol === "https:" };
}

function ownerView(profile: typeof user.$inferSelect) {
  const { id, name, email, emailVerified } = profile;
  return { id, name, email, emailVerified };
}

export async function getSession(headers: Headers) {
  const cookie = cookieToken(headers);
  if (!cookie) return null;
  const [row] = await getDb().select({ lease: session, profile: user }).from(session)
    .innerJoin(user, eq(session.userId, user.id)).where(and(eq(session.id, digest(cookie)), gt(session.expiresAt, new Date())));
  if (!row?.profile.nativeUid) return null;
  try {
    const identity = await tenantAuth().getUser(row.profile.nativeUid);
    if (identity.disabled || identity.email?.toLowerCase() !== row.profile.email ||
        row.lease.createdAt.getTime() < Date.parse(identity.tokensValidAfterTime ?? "")) return null;
    return { session: row.lease, user: ownerView(row.profile) };
  } catch (error) {
    if ((error as { code?: string }).code === "auth/user-not-found") return null;
    throw new HttpError(503, "Could not verify your managed session. Try again shortly.");
  }
}

export async function signOut(headers: Headers) {
  const token = cookieToken(headers);
  if (token) await getDb().delete(session).where(eq(session.id, digest(token)));
  const response = NextResponse.json({ success: true });
  response.cookies.set(cookieName, "", cookieOptions(0));
  return response;
}

export async function authenticate(email: string, password: string, name: string | null) {
  const db = getDb();
  const [prior] = await db.select().from(user).where(eq(user.email, email));
  if (name && prior) throw new HttpError(400, "An account already exists. Log in instead.");
  const native = tenantAuth();
  const migrating = prior && !prior.nativeUid;
  if (migrating) {
    const [credential] = await db.select({ password: account.password }).from(account)
      .where(and(eq(account.userId, prior.id), eq(account.providerId, "credential")));
    if (!credential?.password || !await verifyPassword({ hash: credential.password, password })) throw new HttpError(401, "Email or password is incorrect. Check both and try again.");
  }
  const credentials = { email, password, returnSecureToken: true };
  let tokens;
  if (name || migrating) {
    try {
      tokens = await identityRequest("signUp", { email, password, displayName: name ?? prior!.name });
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 409) throw error;
      if (!migrating) throw new HttpError(400, "An account already exists. Log in instead.");
      // A previous migration may have created the provider user before Fold
      // committed its profile. Both legacy and provider passwords must match.
      tokens = await identityRequest("signInWithPassword", credentials);
    }
  } else {
    tokens = await identityRequest("signInWithPassword", credentials);
  }
  let identity;
  try { identity = await native.verifyIdToken(tokens.idToken, true); }
  catch { throw new HttpError(401, "Could not verify your managed login. Try again."); }
  if (identity.email?.toLowerCase() !== email) throw new HttpError(401, "Managed login does not match this account.");
  if (prior?.nativeUid && prior.nativeUid !== identity.uid) throw new HttpError(401, "Managed login does not match this account.");

  const token = randomBytes(32).toString("base64url");
  const id = digest(token);
  const profile = await db.transaction(async tx => {
    if (migrating) {
      // Existing owner authority was proved before contacting the provider.
      const [linked] = await tx.update(user).set({ nativeUid: identity.uid })
        .where(and(eq(user.id, prior.id), eq(user.email, email), isNull(user.nativeUid))).returning();
      if (linked) await tx.delete(account).where(and(eq(account.userId, prior.id), eq(account.providerId, "credential")));
    } else if (!prior) {
      await tx.insert(user).values({ id: randomUUID(), nativeUid: identity.uid, email,
        name: name ?? identity.name ?? email.split("@")[0], emailVerified: false }).onConflictDoNothing();
    }
    const [owner] = await tx.select().from(user).where(and(eq(user.email, email), eq(user.nativeUid, identity.uid)));
    if (!owner) throw new HttpError(401, "Managed login does not match this account.");
    await tx.insert(workspaces).values({ ownerId: owner.id }).onConflictDoNothing({ target: workspaces.ownerId });
    await tx.insert(session).values({ id, token: id, userId: owner.id,
      createdAt: new Date(identity.auth_time * 1000), expiresAt: new Date(Date.now() + sessionLifetime * 1000), updatedAt: new Date() });
    return owner;
  });
  const response = NextResponse.json({ user: ownerView(profile) }, { headers: { "Cache-Control": "no-store" } });
  response.cookies.set(cookieName, token, cookieOptions(sessionLifetime));
  return response;
}

/** Every session ends, and this device gets a new one. */
export async function changePassword(owner: { id: string; email: string }, current: string, next: string) {
  const db = getDb();
  const [profile] = await db.select({ nativeUid: user.nativeUid }).from(user).where(eq(user.id, owner.id));
  if (!profile?.nativeUid) throw new HttpError(503, "Your password can’t be changed right now. Try again shortly.");
  let known;
  try { known = await identityRequest("signInWithPassword", { email: owner.email, password: current, returnSecureToken: true }); }
  catch (error) {
    // Not a 401: that would say the session has ended.
    if (error instanceof HttpError && error.status === 401) throw new HttpError(400, "Your current password is not right. Check it and try again.");
    throw error;
  }
  if (known.localId !== profile.nativeUid) throw new HttpError(400, "Your current password is not right. Check it and try again.");
  try { await tenantAuth().updateUser(profile.nativeUid, { password: next }); }
  catch (error) {
    if (/password/.test((error as { code?: string }).code ?? "")) throw new HttpError(400, "Choose a stronger password.");
    throw new HttpError(503, "Your password was not changed. Try again shortly.");
  }
  await db.delete(session).where(eq(session.userId, owner.id));
  try { return await authenticate(owner.email, next, null); }
  catch { throw new HttpError(503, "Your password was changed. Sign in again with the new one."); }
}
