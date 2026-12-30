import { eq } from "drizzle-orm";
import { isRecord } from "@/lib/form-schema";
import { getDb } from "@/server/db";
import { requireOwner } from "@/server/owner";
import { endpoint, HttpError, json, readJson, requireOrigin } from "@/server/http";
import { user } from "@/server/schema";

export function GET(request: Request) {
  return endpoint(async () => json({ user: await requireOwner(request) }));
}

export function PATCH(request: Request) {
  return endpoint(async () => {
    const owner = await requireOwner(request);
    requireOrigin(request);
    const body = await readJson(request);
    const name = isRecord(body) && typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 100) throw new HttpError(400, "Enter a name of up to 100 characters.");
    await getDb().update(user).set({ name, updatedAt: new Date() }).where(eq(user.id, owner.id));
    return json({ name });
  });
}
