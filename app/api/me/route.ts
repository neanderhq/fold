import { eq } from "drizzle-orm";
import { isRecord } from "@/lib/form-schema";
import { getDb } from "@/server/db";
import { requireOwner } from "@/server/owner";
import { endpoint, HttpError, json, readJson, requireOrigin } from "@/server/http";
import { pictureAddress, readPicture } from "@/server/pictures";
import { user } from "@/server/schema";

export function GET(request: Request) {
  return endpoint(async () => json({ user: await requireOwner(request) }));
}

export function PATCH(request: Request) {
  return endpoint(async () => {
    const owner = await requireOwner(request);
    requireOrigin(request);
    const body = await readJson(request);
    if (!isRecord(body) || !Object.keys(body).length || Object.keys(body).some(key => key !== "name" && key !== "image")) throw new HttpError(400, "Choose a setting to change.");
    const change: Partial<typeof user.$inferInsert> = { updatedAt: new Date() };
    if ("name" in body) {
      change.name = typeof body.name === "string" ? body.name.trim() : "";
      if (!change.name || change.name.length > 100) throw new HttpError(400, "Enter a name of up to 100 characters.");
    }
    if ("image" in body) change.image = body.image === null ? null : readPicture(body.image, "photo");
    const [saved] = await getDb().update(user).set(change).where(eq(user.id, owner.id)).returning();
    return json({ name: saved.name, image: pictureAddress("/api/me/picture", saved.image) });
  });
}
