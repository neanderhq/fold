import { eq } from "drizzle-orm";
import { getDb } from "@/server/db";
import { requireOwner } from "@/server/owner";
import { endpoint } from "@/server/http";
import { pictureResponse } from "@/server/pictures";
import { user } from "@/server/schema";

export function GET(request: Request) {
  return endpoint(async () => {
    const owner = await requireOwner(request);
    const [row] = await getDb().select({ image: user.image }).from(user).where(eq(user.id, owner.id));
    return pictureResponse(row?.image, "photo");
  });
}
