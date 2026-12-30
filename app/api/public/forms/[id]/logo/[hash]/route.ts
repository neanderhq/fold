import { logoResponse } from "@/server/form-logos";
import { endpoint } from "@/server/http";

export function GET(request: Request, context: { params: Promise<{ id: string; hash: string }> }) {
  return endpoint(async () => {
    const { id, hash } = await context.params;
    return logoResponse(request, id, hash);
  });
}
