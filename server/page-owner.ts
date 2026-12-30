import { cache } from "react";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { validId } from "../lib/form-schema";
import { getSession } from "./auth";
import { getDb } from "./db";
import { forms, workspaces } from "./schema";

/** The person who is signed in, asked once per page. */
export const pageOwner = cache(async () => (await getSession(await headers()))?.user ?? null);

/** Signed out, the layout shows the sign-in at this same address, so the page has nothing to add. */
export async function requireFormPage(id: string) {
  const user = await pageOwner();
  if (!user) return false;
  if (!validId(id)) notFound();
  const [form] = await getDb().select({ id: forms.id }).from(forms)
    .innerJoin(workspaces, eq(forms.workspaceId, workspaces.id))
    .where(and(eq(forms.id, id), eq(workspaces.ownerId, user.id)));
  if (!form) notFound();
  return true;
}
