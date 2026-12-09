import { HttpError } from "./http";

// Preview hosting uses the normal Fold sign-in. The old shared login has no mode.
export const demoMode = () => process.env.NEANDER_TEMPLATE_DEMO === "iframe";

export const DEMO_COOKIE = "neander-demo";

const neanderOrigins = ["https://app.neander.ai", "https://beta.neander.ai", "https://app-staging.neander.ai"];

export function demoFrameAncestors(value = process.env.NEANDER_TEMPLATE_DEMO_FRAME_ANCESTORS) {
  if (value === undefined) return neanderOrigins.join(" ");
  const origins = value.split(/\s+/).filter(entry => neanderOrigins.includes(entry));
  return origins.length ? [...new Set(origins)].join(" ") : "'none'";
}

export function refuseInDemo() {
  if (demoMode()) throw new HttpError(403, "Disabled in the demo");
}

// The same sources next.config.ts used: "/f/:id" and "/((?!f/).*)".
const publicForm = /^\/f(?:\/([^/]+?))(?:\/)?$/;
const application = /^(?:\/((?!f\/).*))(?:\/)?$/;
const policy = "object-src 'none'; base-uri 'self'";

export function framingHeaders(pathname: string, demo = demoMode()): Record<string, string> {
  if (publicForm.test(pathname)) return { "Content-Security-Policy": `frame-ancestors *; ${policy}` };
  if (!application.test(pathname)) return {};
  if (demo) return { "Content-Security-Policy": `frame-ancestors ${demoFrameAncestors()}; ${policy}` };
  return { "Content-Security-Policy": `frame-ancestors 'none'; ${policy}`, "X-Frame-Options": "DENY" };
}
