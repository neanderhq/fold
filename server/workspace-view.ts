import { eq } from "drizzle-orm";
import { countForms } from "./forms-api";
import { getDb } from "./db";
import { pictureAddress } from "./pictures";
import { user as users } from "./schema";
import { ensureWorkspace, publicWorkspace } from "./workspace";
import type { WorkspaceView } from "@/lib/form-types";

type Owner = { id: string; name: string; email: string };

/** Everything the side panel shows, read once with the first page. */
export async function workspaceView(user: Owner): Promise<WorkspaceView> {
  const workspace = await ensureWorkspace(user.id);
  const [{ image }] = await getDb().select({ image: users.image }).from(users).where(eq(users.id, user.id));
  return {
    user: { id: user.id, name: user.name, email: user.email, image: pictureAddress("/api/me/picture", image) },
    workspace: publicWorkspace(workspace),
    counts: await countForms(getDb(), workspace.id),
  };
}
