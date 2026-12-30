import { eq } from "drizzle-orm";
import { getDb } from "@/server/db";
import { requireOwner } from "@/server/owner";
import { endpoint } from "@/server/http";
import { pictureResponse } from "@/server/pictures";
import { workspaces } from "@/server/schema";

/** Only for the owner, so no public page shows it. */
export function GET(request: Request) {
  return endpoint(async () => {
    const owner = await requireOwner(request);
    const [row] = await getDb().select({ logo: workspaces.logo }).from(workspaces).where(eq(workspaces.ownerId, owner.id));
    return pictureResponse(row?.logo, "logo");
  });
}
