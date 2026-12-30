import { eq } from "drizzle-orm";
import { isRecord } from "@/lib/form-schema";
import { getDb } from "@/server/db";
import { ensureWorkspace, requireOwner } from "@/server/owner";
import { endpoint, HttpError, json, readJson, requireOrigin } from "@/server/http";
import { readPicture } from "@/server/pictures";
import { validTimeZone } from "@/server/response-filters";
import { workspaces } from "@/server/schema";
import { publicWorkspace } from "@/server/workspace";

export function GET(request: Request) {
  return endpoint(async () => json(await ensureWorkspace((await requireOwner(request)).id)));
}

/** The company's name, logo and time zone. Sends only what changed. */
export function PATCH(request: Request) {
  return endpoint(async () => {
    const owner = await requireOwner(request);
    requireOrigin(request);
    const body = await readJson(request);
    if (!isRecord(body) || !Object.keys(body).length || Object.keys(body).some(key => !["name", "logo", "timeZone"].includes(key))) throw new HttpError(400, "Choose a setting to change.");
    const change: Partial<typeof workspaces.$inferInsert> = {};
    if ("name" in body) {
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!name || name.length > 80) throw new HttpError(400, "Enter a name of up to 80 characters.");
      change.name = name;
    }
    if ("logo" in body) change.logo = body.logo === null ? null : readPicture(body.logo, "logo");
    if ("timeZone" in body) {
      if (body.timeZone !== null && (typeof body.timeZone !== "string" || !validTimeZone(body.timeZone))) throw new HttpError(400, "Choose a time zone from the list.");
      change.timeZone = body.timeZone as string | null;
    }
    const { id } = await ensureWorkspace(owner.id);
    await getDb().update(workspaces).set(change).where(eq(workspaces.id, id));
    return json(publicWorkspace(await ensureWorkspace(owner.id)));
  });
}
