// Verify the production image (or explicitly selected local standalone build).
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, writeFile, readFile, rm, mkdir, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import pg from "pg";
import { startNativeFixtures } from "./test-native-services.mjs";

const exec = promisify(execFile);
const FORM = "f01d0000-0000-4000-8000-000000000001";

async function main() {
  const local = process.argv.includes("--standalone");
  const image = process.env.NEANDER_TEMPLATE_IMAGE, databaseUrl = process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL;
  const password = process.env.DEMO_PASSWORD;
  assert.ok((image || local) && databaseUrl && password, "Use a built app, a disposable database and seed password");
  assert.equal(process.env.DATABASE_URL, databaseUrl);
  const origin = new URL(process.env.FOLD_APP_URL ?? process.env.NEANDER_TEMPLATE_TEST_ORIGIN);
  const testAppSecret = process.env.FOLD_APP_SECRET ?? randomBytes(32).toString("hex");
  for (const url of [origin, new URL(databaseUrl)]) {
    assert.ok(["127.0.0.1", "localhost"].includes(url.hostname), "Use isolated loopback fixtures only.");
  }
  assert.equal(origin.protocol, "http:");
  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const name = "fold-check-" + suffix, directory = await mkdtemp(join(tmpdir(), "fold-check-"));
  const bundle = join(directory, "neander_environment");
  const db = new pg.Client({ connectionString: databaseUrl });
  const newDatabases = [];
  let fixtures, browser, attached = false, connected = false, child;

  async function run(command, args, options = {}) {
    try {
      const result = await exec(command, args, { timeout: 240000, maxBuffer: 16 * 1024 * 1024, ...options });
      process.stdout.write(result.stdout); process.stderr.write(result.stderr);
    } catch (error) {
      process.stdout.write(error.stdout || ""); process.stderr.write(error.stderr || ""); throw error;
    }
  }
  async function ready() {
    for (let attempt = 0; attempt < 120; attempt++) {
      try { if ((await fetch(`${origin.origin}/api/health`)).ok) return; } catch {}
      if (child?.exitCode != null) break;
      await delay(500);
    }
    throw new Error("Fold runtime did not become ready");
  }
  async function start(url, extra = {}) {
    const runtime = new URL(url);
    if (!local && process.platform === "darwin") runtime.hostname = "host.docker.internal";
    const environment = {
      ...(local ? fixtures.environment : fixtures.runtimeEnvironment),
      DATABASE_URL: runtime.href, FOLD_APP_URL: origin.origin, FOLD_APP_SECRET: testAppSecret, ...extra,
    };
    if (local) {
      child = spawn(process.execPath, [".next/standalone/server.js"], {
        stdio: "inherit", env: { ...process.env, ...environment, NODE_ENV: "production", PORT: origin.port, HOSTNAME: "127.0.0.1" },
      });
    } else {
      await writeFile(bundle, Object.entries(environment).map(([key, value]) => `${key}=${value}`).join("\n") + "\n", { mode: 0o644 });
      const networking = process.platform === "linux" ? ["--network", "host", "--env", `PORT=${origin.port}`] : ["--publish", `127.0.0.1:${origin.port}:8080`];
      await exec("docker", ["run", "--detach", "--name", name, "--mount",
        `type=bind,src=${bundle},dst=/run/secrets/neander_environment,readonly`, ...networking, image], { timeout: 60000 });
      attached = true;
    }
    await ready();
  }
  async function stop() {
    if (local && child) {
      if (child.exitCode === null && child.signalCode === null) {
        const ended = once(child, "exit"); child.kill("SIGTERM"); await ended;
      }
      child = undefined;
    }
    if (attached) {
      await exec("docker", ["rm", "--force", name], { timeout: 30000 });
      attached = false;
    }
  }
  async function temporaryDb(label) {
    const database = "fold_" + label + "_" + suffix;
    await db.query(`CREATE DATABASE ${database}`);
    newDatabases.push(database);
    await db.query(`ALTER DATABASE ${database} SET timezone = 'UTC'`);
    const url = new URL(databaseUrl);
    url.pathname = "/" + database;
    return url.href;
  }
  function fixtureEnv(url) {
    return { ...process.env, ...fixtures.environment, DATABASE_URL: url, NEANDER_TEMPLATE_TEST_DATABASE_URL: url,
      FOLD_APP_URL: origin.origin, FOLD_APP_SECRET: testAppSecret, PLAYWRIGHT_MODULE: "playwright" };
  }
  async function verifyDemo(url) {
    await run(process.execPath, [resolve(".neander/migrate.mjs")], { env: fixtureEnv(url) });
    await run("pnpm", ["db:seed"], { env: fixtureEnv(url) });
    const parent = "https://app-staging.neander.ai/fold-showcase-browser-test";
    const publicOrigin = `https://localhost:${origin.port}`;
    const preview = { FOLD_APP_URL: publicOrigin, NEANDER_TEMPLATE_DEMO: "iframe",
      NEANDER_TEMPLATE_DEMO_FRAME_ANCESTORS: new URL(parent).origin };
    await start(url, preview);
    assert.equal((await fetch(origin.origin + "/neander-demo", { redirect: "manual" })).status, 404);
    const response = await fetch(origin.origin + "/");
    assert.equal(response.headers.get("x-frame-options"), null);
    assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
    assert.match(response.headers.get("content-security-policy"), /^frame-ancestors https:\/\/app-staging\.neander\.ai;/);
    const publicForm = await fetch(`${origin.origin}/f/${FORM}`);
    assert.equal(publicForm.status, 200);
    assert.equal(publicForm.headers.get("content-security-policy"), response.headers.get("content-security-policy"));

    const contexts = [];
    try {
      async function visitor(name) {
        const context = await browser.newContext();
        contexts.push(context);
        const page = await context.newPage();
        await page.route(parent, route => route.fulfill({ contentType: "text/html", body:
          `<iframe title="Fold live demo" src="${publicOrigin}/" sandbox="allow-scripts allow-same-origin allow-forms" width="960" height="750"></iframe>` }));
        // Present distinct HTTPS sites to Chromium while forwarding every Fold request
        // to the real standalone app. The browser enforces its normal framing and cookies.
        await page.route(`${publicOrigin}/**`, async route => {
          const requestUrl = new URL(route.request().url());
          const localUrl = new URL(requestUrl.pathname + requestUrl.search, origin);
          const headers = await route.request().allHeaders();
          delete headers.host;
          const response = await route.fetch({ url: localUrl.href, headers, maxRedirects: 0 });
          if (requestUrl.pathname === "/api/auth/sign-up/email" && response.ok()) {
            const session = response.headersArray().find(header =>
              header.name.toLowerCase() === "set-cookie" && header.value.startsWith("fold.session="));
            assert.ok(session && /; secure(?:;|$)/i.test(session.value)
              && /; samesite=none(?:;|$)/i.test(session.value) && /; partitioned(?:;|$)/i.test(session.value),
            "Normal sign-up must issue a frame-compatible session");
          }
          await route.fulfill({ response });
        });
        const warning = "Shared demo — use fictional data.";
        await page.goto(publicOrigin);
        await page.getByText(warning, { exact: true }).waitFor();

        await page.goto(parent);
        const frame = page.frameLocator('iframe[title="Fold live demo"]');
        await frame.getByRole("heading", { name: "Log in to Fold" }).waitFor();
        await frame.getByRole("button", { name: "New to Fold? Create an account." }).click();
        await frame.getByLabel("Your name").fill(name);
        await frame.getByLabel("Email", { exact: true }).fill(`${name.toLowerCase()}@fold-showcase.test`);
        await frame.getByLabel("Password", { exact: true }).fill(`Fictional-${randomUUID()}`);
        const registration = page.waitForResponse(response => response.url().endsWith("/api/auth/sign-up/email"));
        await frame.getByRole("button", { name: "Create your workspace" }).click();
        const signedIn = await registration;
        assert.equal(signedIn.status(), 200, `The in-frame sign-up returned HTTP ${signedIn.status()}`);
        await frame.getByRole("heading", { name: "Your first form starts here" }).waitFor();
        await page.reload();
        await frame.getByRole("heading", { name: "Your first form starts here" }).waitFor();
        assert.equal(await frame.getByText(warning, { exact: true }).count(), 0);
        return { page, frame };
      }
      const { page: firstPage, frame: first } = await visitor("Avery");
      await first.getByRole("button", { name: "Create a form", exact: true }).click();
      const creation = firstPage.waitForResponse(response => response.url() === publicOrigin + "/api/forms"
        && response.request().method() === "POST");
      await first.getByRole("button", { name: /Customer feedback/ }).click();
      const created = await creation;
      assert.equal(created.status(), 201);
      const { id: formId } = await created.json();
      assert.match(formId, /^[a-f0-9-]{36}$/);
      await first.getByLabel("Form title").fill("Avery's imaginary form");
      await first.getByRole("status", { name: "Draft save status" }).getByText("All changes saved").waitFor();
      const { frame: second } = await visitor("Mika");
      assert.equal(await second.getByText("Avery's imaginary form", { exact: true }).count(), 0);
      const ownerStatus = await first.locator("body").evaluate(async (_body, id) => (await fetch(`/api/forms/${id}`)).status, formId);
      assert.equal(ownerStatus, 200);
      const otherStatus = await second.locator("body").evaluate(async (_body, id) => (await fetch(`/api/forms/${id}`)).status, formId);
      assert.equal(otherStatus, 404);
      const forbidden = await first.locator("body").evaluate(async (_body, id) => (await fetch(`/api/forms/${id}/publish`, {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}",
      })).status, formId);
      assert.equal(forbidden, 403);

      const reset = await temporaryDb("showcase_reset");
      await run(process.execPath, [resolve(".neander/migrate.mjs")], { env: fixtureEnv(reset) });
      await run("pnpm", ["db:seed"], { env: fixtureEnv(reset) });
      await stop();
      await start(reset, preview);
      await firstPage.reload();
      await first.getByRole("heading", { name: "Log in to Fold" }).waitFor();
      const resetForm = await fetch(`${origin.origin}/api/public/forms/${FORM}`);
      assert.equal(resetForm.status, 200);
      assert.equal((await resetForm.json()).title, "Customer feedback");

      const externalParent = "https://external.example.test/fold-showcase-browser-test";
      await firstPage.route(externalParent, route => route.fulfill({ contentType: "text/html", body:
        `<iframe src="${publicOrigin}/f/${FORM}"></iframe>` }));
      const blocked = firstPage.waitForEvent("console", {
        predicate: message => message.type() === "error" && message.text().includes("frame-ancestors"),
      });
      await firstPage.goto(externalParent);
      await blocked;
    } finally {
      await Promise.all(contexts.map(async context => {
        // A frame may still be fetching assets as the last assertion finishes.
        await Promise.all(context.pages().map(page => page.unrouteAll({ behavior: "ignoreErrors" })));
        await context.close();
      }));
      await stop();
    }
    console.log("FOLD_DEMO_PASSED: normal signup in the shared iframe, private drafts, and blocked publishing");
  }
  async function json(response, status = 200) {
    assert.equal(response.status(), status, await response.text());
    return response.json();
  }

  try {
    await db.connect(); connected = true;
    fixtures = await startNativeFixtures();
    browser = await chromium.launch();
    if (process.argv.includes("--showcase-only")) {
      await verifyDemo(await temporaryDb("demo"));
      return;
    }
    const migrate = resolve(".neander/migrate.mjs");

    const empty = await temporaryDb("empty");
    await run(process.execPath, [migrate], { env: fixtureEnv(empty) });
    await start(empty);
    await run(process.execPath, ["scripts/test-first-use-browser.cjs"], { env: fixtureEnv(empty) });
    await stop();

    // Start with the actual pre-port migrations and seed, then upgrade it.
    const legacy = await temporaryDb("legacy"), old = join(directory, "pre-port");
    await mkdir(join(old, "drizzle", "meta"), { recursive: true });
    const journal = JSON.parse(await readFile("drizzle/meta/_journal.json", "utf8"));
    journal.entries = journal.entries.filter(entry => entry.idx < 5);
    for (const entry of journal.entries) await copyFile(`drizzle/${entry.tag}.sql`, join(old, "drizzle", entry.tag + ".sql"));
    await writeFile(join(old, "drizzle", "meta", "_journal.json"), JSON.stringify(journal));
    await run(process.execPath, [migrate], { env: fixtureEnv(legacy), cwd: old });
    await run("pnpm", ["db:seed"], { env: fixtureEnv(legacy) });
    const previous = new pg.Client({ connectionString: legacy });
    await previous.connect();
    try {
      const [answer] = (await previous.query("SELECT id,answers FROM responses WHERE form_id=$1 ORDER BY id", [FORM])).rows;
      const ownerId = "fold-template-owner";
      const field = "f01d0000-0000-4000-8000-000000000101";
      const sheet = { connection: { title: "Fictional archival sheet", spreadsheetId: "fictional-sheet-1234", sheetId: 1,
        fields: [{ id: field, label: "Your name", type: "short_text" }] } };
      const alerted = { address: "owner@fold.test", enabled: true, challenge: { address: "obsolete@example.invalid" } };
      await previous.query("INSERT INTO response_settings(form_id,sheets,alert) VALUES($1,$2,$3)", [FORM, sheet, alerted]);
      await previous.query("INSERT INTO response_deliveries(form_id,response_id,kind,status,alert_payload) VALUES($1,$2,'alert','failed',$3),($1,$2,'sheets','pending',null)",
        [FORM, answer.id, { format: "plain", message: { to: "owner@fold.test", text: "Fictional older payload" } }]);
      const [earlier] = (await previous.query("SELECT id FROM responses WHERE form_id=$1 AND id<>$2 ORDER BY id LIMIT 1", [FORM, answer.id])).rows;
      await previous.query("INSERT INTO response_deliveries(form_id,response_id,kind,status,detail) VALUES($1,$2,'alert','uncertain','Previous direct SES acceptance unconfirmed')",
        [FORM, earlier.id]);
      await run(process.execPath, [migrate], { env: fixtureEnv(legacy) });
      await start(legacy);
      const check = await browser.newContext();
      const create = body => check.request.post(origin.origin + "/api/auth/sign-up/email", { headers: { origin: origin.origin }, data: body });
      const login = data => check.request.post(origin.origin + "/api/auth/sign-in/email", { headers: { origin: origin.origin }, data });
      const email = "owner@fold.test";
      await json(await create({ name: "Untrusted duplicate", email, password: "Different fictional password!" }), 400);
      await json(await login({ email, password: "Different fictional password!" }), 401);
      assert.equal((await previous.query('SELECT native_uid FROM "user" WHERE id = $1', [ownerId])).rows[0].native_uid, null);
      assert.equal((await json(await login({ email, password }))).user.id, ownerId);
      assert.equal((await previous.query("SELECT 1 FROM account WHERE user_id = $1", [ownerId])).rowCount, 0);
      await stop(); await start(legacy);
      const privatePath = origin.origin + "/api/forms/" + FORM;
      assert.deepEqual((await json(await check.request.get(privatePath + "/responses/" + answer.id))).answers, answer.answers);
      const settings = await json(await check.request.get(privatePath + "/integrations"));
      assert.deepEqual(settings.sheets.connection, sheet.connection);
      assert.equal(settings.sheets.shareWith, null);
      assert.equal(settings.sheets.code, null);
      const oldAlert = settings.recent.find(row => row.responseId === answer.id && row.kind === "alert");
      const directAlert = settings.recent.find(row => row.responseId === earlier.id && row.kind === "alert");
      assert.equal(oldAlert.status, "uncertain");
      assert.equal(directAlert.status, "uncertain");
      assert.match(directAlert.detail, /direct SES/);
      const action = data => check.request.post(privatePath + "/integrations", { headers: { origin: origin.origin }, data });
      assert.equal(settings.alert.enabled, true);
      assert.equal(settings.alert.awaitingCode, false);
      assert.equal(oldAlert.canCheckMail, false);
      assert.equal(directAlert.canCheckMail, false);
      await json(await action({ action: "retry", responseId: answer.id, kind: "alert" }), 409);
      await json(await action({ action: "retry", responseId: earlier.id, kind: "alert" }), 409);
      assert.equal((await previous.query("SELECT count(*)::int AS n FROM mail_jobs")).rows[0].n, 0);
      const screenshots = process.env.FOLD_CAPTURE_DIRECTORY;
      if (screenshots) {
        const file = join(screenshots, "screenshots");
        await mkdir(file, { recursive: true });
        const settingsPage = await check.newPage();
        await settingsPage.goto(origin.origin + "/forms/" + FORM + "/integrations");
        await settingsPage.getByText("Fictional archival sheet", { exact: false }).waitFor();
        for (const width of [1440, 375]) {
          await settingsPage.setViewportSize({ width, height: 812 });
          assert.ok(await settingsPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          await settingsPage.screenshot({ path: join(file, `sheets-paused-${width}.png`), fullPage: true });
        }
      }
      await json(await action({ action: "retry", responseId: answer.id, kind: "sheets" }), 409);
      await json(await action({ action: "sheets-disconnect" }));
      assert.equal((await json(await check.request.get(privatePath + "/integrations"))).recent.find(row => row.kind === "sheets").status, "cancelled");
      assert.deepEqual((await json(await check.request.get(privatePath + "/responses/" + answer.id))).answers, answer.answers);
      await check.close();
    } finally { await previous.end(); }
    await stop();
    console.log("FOLD_UPGRADE_PASSED: pre-port data, password-proved adoption, preserved owner ID and answer, restart, paused mapping and safe disconnect");

    // The normal template seed ran in the caller's separate disposable DB.
    await start(databaseUrl);
    const before = (await db.query("SELECT id,draft,published FROM forms ORDER BY id")).rows;
    assert.equal(before.length, 3);
    await run("pnpm", ["db:seed"]);
    assert.deepEqual((await db.query("SELECT id,draft,published FROM forms ORDER BY id")).rows, before);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM responses")).rows[0].n, 5);
    const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } }), page = await context.newPage();
    await page.goto(origin.origin);
    assert.match(await page.title(), /Fold/);
    await page.getByLabel("Email", { exact: true }).fill("owner@fold.test");
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Log in", exact: true }).click();
    await page.getByRole("heading", { name: "Customer feedback", exact: true }).waitFor();
    const url = origin.origin + "/api/forms/" + FORM;
    const oldDraft = (await json(await context.request.get(url))).draft;
    const edited = { ...oldDraft, title: "Fictional template edit " + suffix };
    await json(await context.request.patch(url, { headers: { origin: origin.origin }, data: edited }));
    await run("pnpm", ["db:seed"]);
    await stop(); await start(databaseUrl);
    assert.deepEqual((await json(await context.request.get(url))).draft, edited);
    const anonymous = await browser.newContext();
    assert.equal((await json(await anonymous.request.get(origin.origin + "/api/public/forms/" + FORM))).title, oldDraft.title);
    assert.equal((await anonymous.request.get(origin.origin + "/api/forms")).status(), 401);
    await json(await context.request.patch(url, { headers: { origin: origin.origin }, data: oldDraft }));
    await context.close(); await anonymous.close();
    const env = fixtureEnv(databaseUrl);
    await run(process.execPath, ["scripts/test-foundation.mjs", "--in-process"], { env });
    await run(process.execPath, ["scripts/test-foundation.mjs", `--origin=${origin.origin}`], { env });
    await run(process.execPath, ["scripts/test-builder.mjs", `--origin=${origin.origin}`], { env });
    await run(process.execPath, ["scripts/test-managed-account.mjs"], { env });
    await run(process.execPath, ["scripts/test-sheets.mjs"], { env });
    for (const suite of ["builder", "response-navigation", "editor", "product-polish", "multi-page", "conditional"]) {
      await run(process.execPath, [`scripts/test-${suite}-browser.cjs`], { env });
    }
    const mailEnv = { ...env, FOLD_MAIL_RESTART_FILE: join(directory, "mail-restart.json") };
    await run(process.execPath, ["scripts/test-delivery-browser.cjs"], { env: mailEnv });
    await stop(); await start(databaseUrl);
    await run(process.execPath, ["scripts/test-delivery-browser.cjs", "--resume"], { env: mailEnv });
    await stop();
    await verifyDemo(await temporaryDb("demo"));
    console.log("PASS: Fold production runtime, managed fixtures, empty first use, historical upgrade, separate seed and restart, and desktop/mobile suites");
  } finally {
    await browser?.close();
    await stop();
    if (connected) {
      for (const database of newDatabases) await db.query(`DROP DATABASE ${database} WITH (FORCE)`);
      await db.end();
    }
    await fixtures?.close();
    await rm(directory, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
