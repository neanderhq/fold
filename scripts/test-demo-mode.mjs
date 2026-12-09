import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const root = new URL("../", import.meta.url).href;
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === "next/navigation") return nextResolve("next/navigation.js", context);
  if (specifier.startsWith("@/")) return nextResolve(new URL(`${specifier.slice(2)}.ts`, root).href, context);
  if (specifier.startsWith(".") && context.parentURL?.startsWith(root) && !context.parentURL.includes("/node_modules/") && !/\.[a-z]+$/i.test(specifier)) return nextResolve(new URL(`${specifier}.ts`, context.parentURL).href, context);
  return nextResolve(specifier, context);
} });
const origin = "https://fold.example.invalid";
process.env.FOLD_APP_URL = origin;
// Never contacted: every request below is refused before a query runs.
process.env.DATABASE_URL = "postgresql://unused:unused@127.0.0.1:9/unused";
const { demoFrameAncestors, demoMode, framingHeaders, refuseInDemo } = await import("../server/demo.ts");
const { signOut } = await import("../server/auth.ts");
const { deliverySettingsApi } = await import("../server/delivery-settings.ts");
const { endpoint } = await import("../server/http.ts");
const { mailConfigured } = await import("../server/managed-email.ts");
const authRoute = await import("../app/api/auth/[...all]/route.ts");
const demoEntry = await import("../app/neander-demo/route.ts");

async function withDemo(value, action) {
  const previous = process.env.NEANDER_TEMPLATE_DEMO;
  if (value === undefined) delete process.env.NEANDER_TEMPLATE_DEMO;
  else process.env.NEANDER_TEMPLATE_DEMO = value;
  try { return await action(); }
  finally {
    if (previous === undefined) delete process.env.NEANDER_TEMPLATE_DEMO;
    else process.env.NEANDER_TEMPLATE_DEMO = previous;
  }
}
const post = (path, body) => new Request(origin + path, {
  method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
});

test("only iframe turns demo mode on", async () => {
  for (const [value, expected] of [[undefined, false], ["", false], ["0", false], ["true", false], ["1", false], ["iframe", true]]) {
    assert.equal(await withDemo(value, demoMode), expected, String(value));
  }
});

test("demo frame ancestors allow only the known Neander origins", () => {
  const neander = "https://app.neander.ai https://beta.neander.ai https://app-staging.neander.ai";
  assert.equal(demoFrameAncestors(undefined), neander);
  assert.equal(demoFrameAncestors("https://beta.neander.ai"), "https://beta.neander.ai");
  assert.equal(demoFrameAncestors("http://beta.neander.ai https://x.invalid/path * 'self'"), "'none'");
  assert.equal(demoFrameAncestors(" https://a.invalid https://beta.neander.ai https://beta.neander.ai "), "https://beta.neander.ai");
});

test("framing headers match the previous configuration outside demo mode", () => {
  const closed = { "Content-Security-Policy": "frame-ancestors 'none'; object-src 'none'; base-uri 'self'", "X-Frame-Options": "DENY" };
  for (const path of ["/", "/forms/x", "/api/forms", "/f", "/_next/static/chunks/a.js", "/neander-demo"]) {
    assert.deepEqual(framingHeaders(path, false), closed, path);
  }
  assert.deepEqual(framingHeaders("/f/abc", false), { "Content-Security-Policy": "frame-ancestors *; object-src 'none'; base-uri 'self'" });
  assert.deepEqual(framingHeaders("/f/abc/def", false), {});
});

test("demo framing allows the Neander origins and drops X-Frame-Options", () => {
  const headers = framingHeaders("/", true);
  assert.equal(headers["X-Frame-Options"], undefined);
  assert.match(headers["Content-Security-Policy"], /^frame-ancestors https:\/\/app\.neander\.ai .*; object-src 'none'; base-uri 'self'$/);
  assert.deepEqual(framingHeaders("/f/abc", true), headers);
  assert.deepEqual(framingHeaders("/f/abc/def", true), headers);
});

test("refuseInDemo blocks only in demo mode", async () => {
  await withDemo(undefined, () => refuseInDemo());
  await withDemo("iframe", () => assert.throws(() => refuseInDemo(), { status: 403, message: "Disabled in the demo" }));
});

test("the shared login never creates a session", async () => {
  for (const value of [undefined, "1", "iframe"]) {
    await withDemo(value, () => assert.rejects(async () => demoEntry.GET(),
      error => error.digest === "NEXT_HTTP_ERROR_FALLBACK;404"));
  }
});

test("demo session cookies work in a cross-site frame; ordinary cookies are unchanged", async () => {
  const cookie = () => signOut(new Headers()).then(response => response.headers.get("set-cookie"));
  const ordinary = await withDemo(undefined, cookie);
  assert.match(ordinary, /SameSite=lax/i);
  assert.match(ordinary, /Secure/);
  assert.doesNotMatch(ordinary, /Partitioned/i);
  const demo = await withDemo("iframe", cookie);
  assert.match(demo, /SameSite=none/i);
  assert.match(demo, /Secure/);
  assert.match(demo, /Partitioned/i);
});

test("password recovery is refused in demo mode", async () => {
  for (const [action, body] of [["request-password-reset", { email: "owner@fold.test" }], ["reset-password", { token: "x".repeat(20), newPassword: "y".repeat(12) }]]) {
    const refused = await withDemo("iframe", () => authRoute.POST(post(`/api/auth/${action}`, body)));
    assert.equal(refused.status, 403, action);
    assert.deepEqual(await refused.json(), { error: "Disabled in the demo" });
    const ordinary = await withDemo(undefined, () => authRoute.POST(post(`/api/auth/${action}`, body)));
    assert.notEqual(ordinary.status, 403, action);
  }
});

test("delivery settings can only be turned off in demo mode", async () => {
  const owner = { id: "fixture-owner", email: "owner@fold.test", emailVerified: true };
  const form = "f01d0000-0000-4000-8000-000000000001";
  for (const action of ["alert-start", "alert-confirm", "sheets-start", "sheets-connect", "retry"]) {
    const response = await withDemo("iframe", () => endpoint(() => deliverySettingsApi(post("/api/forms/x/integrations", { action }), owner, "workspace", form, null)));
    assert.equal(response.status, 403, action);
    assert.deepEqual(await response.json(), { error: "Disabled in the demo" });
  }
});

test("outbound email is never configured in demo mode", async () => {
  const names = ["AWS_REGION", "FOLD_APP_SECRET", "NEANDER_EMAIL_API_URL"];
  const previous = names.map(name => process.env[name]);
  Object.assign(process.env, { AWS_REGION: "us-east-1", FOLD_APP_SECRET: "fictional-secret", NEANDER_EMAIL_API_URL: "https://mail.example.invalid" });
  try {
    assert.equal(await withDemo(undefined, mailConfigured), true);
    assert.equal(await withDemo("iframe", mailConfigured), false);
  } finally {
    names.forEach((name, index) => previous[index] === undefined ? delete process.env[name] : process.env[name] = previous[index]);
  }
});
