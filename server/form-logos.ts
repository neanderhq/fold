import { createHash } from "node:crypto";
import { and, eq, lt, notInArray, sql } from "drizzle-orm";
import { isRecord, logoAddress, validId, type FormSchema } from "@/lib/form-schema";
import { getSession } from "./auth";
import { getDb } from "./db";
import { HttpError, json, readJson } from "./http";
import { pictureResponse, readPicture } from "./pictures";
import { formLogos, forms, workspaces } from "./schema";

type Database = Pick<ReturnType<typeof getDb>, "select" | "insert" | "delete">;
const hashOf = (schema: FormSchema | null | undefined, formId: string) => schema?.logoUrl?.startsWith(logoAddress(formId, "")) ? [schema.logoUrl.slice(logoAddress(formId, "").length)] : [];

/** Keeps the picture and answers with its address. The form shows it once its draft names that address, visitors once that is published. */
export async function saveLogo(request: Request, owned: ReturnType<typeof and>) {
  const body = await readJson(request);
  if (!isRecord(body) || Object.keys(body).some(key => key !== "logo")) throw new HttpError(400, "Supply only a logo.");
  const picture = readPicture(body.logo, "logo"), hash = createHash("sha256").update(picture).digest("hex");
  return getDb().transaction(async transaction => {
    const [form] = await transaction.select().from(forms).where(owned).for("update");
    if (!form) throw new HttpError(404, "Form not found.");
    // Tried and not kept. A day leaves time for a draft that is still open in another window.
    const used = [hash, ...[form.draft, form.unfinished, form.published].flatMap(schema => hashOf(schema, form.id))];
    await transaction.delete(formLogos).where(and(eq(formLogos.formId, form.id), notInArray(formLogos.hash, used), lt(formLogos.createdAt, sql`now() - interval '1 day'`)));
    await transaction.insert(formLogos).values({ formId: form.id, hash, picture }).onConflictDoNothing();
    return json({ logoUrl: logoAddress(form.id, hash) }, 201);
  });
}

/** A copied form gets logos of its own. */
export async function copyLogos(db: Database, from: { id: string; draft: FormSchema; unfinished: FormSchema | null }, to: string) {
  const hashes = new Set([...hashOf(from.draft, from.id), ...hashOf(from.unfinished, from.id)]);
  for (const hash of hashes) {
    const [logo] = await db.select().from(formLogos).where(and(eq(formLogos.formId, from.id), eq(formLogos.hash, hash)));
    if (logo) await db.insert(formLogos).values({ formId: to, hash, picture: logo.picture });
  }
}
export const withCopiedLogo = (schema: FormSchema, from: string, to: string): FormSchema => {
  const [hash] = hashOf(schema, from);
  return hash ? { ...schema, logoUrl: logoAddress(to, hash) } : schema;
};

/** Everyone sees the logo of the published version. Any other one is only for the form's owner. */
export async function logoResponse(request: Request, formId: string, hash: string) {
  const missing = new HttpError(404, "No picture yet.");
  if (!validId(formId) || !/^[0-9a-f]{64}$/.test(hash)) throw missing;
  const [row] = await getDb().select({ picture: formLogos.picture, published: forms.published, isPublished: forms.isPublished, archived: forms.archived, ownerId: workspaces.ownerId })
    .from(formLogos).innerJoin(forms, eq(forms.id, formLogos.formId)).innerJoin(workspaces, eq(workspaces.id, forms.workspaceId))
    .where(and(eq(formLogos.formId, formId), eq(formLogos.hash, hash)));
  if (!row) throw missing;
  const open = row.isPublished && !row.archived && hashOf(row.published, formId)[0] === hash;
  if (!open && (await getSession(request.headers))?.user.id !== row.ownerId) throw missing;
  return pictureResponse(row.picture, "logo");
}
