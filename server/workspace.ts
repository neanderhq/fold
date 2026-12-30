import { eq } from "drizzle-orm";
import { getDb } from "./db";
import { pictureAddress } from "./pictures";
import { workspaces } from "./schema";

export async function ensureWorkspace(ownerId: string) {
  await getDb().insert(workspaces).values({ ownerId }).onConflictDoNothing({ target: workspaces.ownerId });
  const [workspace] = await getDb().select().from(workspaces).where(eq(workspaces.ownerId, ownerId));
  return workspace;
}

/** What the pages need. */
export function publicWorkspace({ name, logo, timeZone }: Pick<typeof workspaces.$inferSelect, "name" | "logo" | "timeZone">) {
  return { name, timeZone, logo: pictureAddress("/api/workspace/logo", logo) };
}
