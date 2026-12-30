import { eq } from "drizzle-orm";
import { getDb } from "@/server/db";
import { requireOwner } from "@/server/owner";
import { endpoint, HttpError } from "@/server/http";
import { workspaces } from "@/server/schema";

/** Only for the owner. The address changes with the picture, so the browser may keep it. */
export function GET(request: Request) {
  return endpoint(async () => {
    const owner = await requireOwner(request);
    const [row] = await getDb().select({ logo: workspaces.logo }).from(workspaces).where(eq(workspaces.ownerId, owner.id));
    if (!row?.logo) throw new HttpError(404, "No logo yet.");
    return new Response(Buffer.from(row.logo, "base64"), { headers: {
      "Content-Type": "image/png", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=31536000, immutable",
    } });
  });
}
