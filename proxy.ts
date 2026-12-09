import { NextResponse, type NextRequest } from "next/server.js";
import { DEMO_COOKIE, demoMode, framingHeaders } from "@/server/demo";

// Framing headers are decided per request because demo mode is a runtime setting.
export function proxy(request: NextRequest) {
  const response = NextResponse.next();
  for (const [name, value] of Object.entries(framingHeaders(request.nextUrl.pathname))) response.headers.set(name, value);
  if (demoMode()) {
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
    if (!request.nextUrl.pathname.startsWith("/_next/") && !request.cookies.has(DEMO_COOKIE)) {
      response.cookies.set(DEMO_COOKIE, "1", { path: "/", sameSite: "none", secure: true, partitioned: true });
    }
  }
  return response;
}
