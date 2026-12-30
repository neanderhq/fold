import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb } from "./db";
import { HttpError } from "./http";
import { workspaces } from "./schema";

export async function ensureWorkspace(ownerId: string) {
  await getDb().insert(workspaces).values({ ownerId }).onConflictDoNothing({ target: workspaces.ownerId });
  const [workspace] = await getDb().select().from(workspaces).where(eq(workspaces.ownerId, ownerId));
  return workspace;
}

const logoLimit = 128 * 1024;
const pngStart = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The browser redraws every picture as a small PNG and sends it as base64. */
export function readLogo(value: unknown) {
  const picture = typeof value === "string" && /^[A-Za-z0-9+/]+={0,2}$/.test(value) ? Buffer.from(value, "base64") : null;
  if (!picture?.subarray(0, 8).equals(pngStart)) throw new HttpError(400, "This file couldn’t be opened as a picture. Try a PNG or JPEG file.");
  if (picture.length > logoLimit) throw new HttpError(400, "This picture has too much detail. Choose a simpler one.");
  return picture.toString("base64");
}

/** What the pages need. The logo is an address that changes with the picture. */
export function publicWorkspace({ name, logo, timeZone }: Pick<typeof workspaces.$inferSelect, "name" | "logo" | "timeZone">) {
  return { name, timeZone, logo: logo && `/api/workspace/logo?v=${createHash("sha256").update(logo).digest("hex").slice(0, 16)}` };
}
