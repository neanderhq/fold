import { countForms } from "./forms-api";
import { getDb } from "./db";
import { ensureWorkspace } from "./workspace";
import type { WorkspaceView } from "@/lib/form-types";

type Owner = { id: string; name: string; email: string };

/** Everything the side panel shows, read once with the first page. */
export async function workspaceView(user: Owner): Promise<WorkspaceView> {
  const workspace = await ensureWorkspace(user.id);
  return {
    user: { id: user.id, name: user.name, email: user.email },
    workspace: { name: workspace.name, logo: workspace.logo, timeZone: workspace.timeZone },
    counts: await countForms(getDb(), workspace.id),
  };
}
