// Verify the production image (or explicitly selected local standalone build).
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, writeFile, readFile, rm, mkdir, copyFile, chmod } from "node:fs/promises";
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
  const builderOnly = process.argv.includes("--builder-only");
  const image = process.env.NEANDER_TEMPLATE_IMAGE, databaseUrl = process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL;
  const password = process.env.DEMO_PASSWORD;
  assert.ok((image || local) && databaseUrl, "Use a built app and a disposable database");
  if (!builderOnly) assert.ok(password, "Supply a seed password for the full production suite");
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
  const recoveryEvents = join(directory, "recovery-events");
  const recoveryObserver = join(directory, "observe-recovery.cjs");
  const previewHelper = join(directory, "preview-account-link.cjs");
  const mountedPreviewHelper = "/run/secrets/fold-test-preview-account-link.cjs";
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
  async function start(url, bindings = {}) {
    const runtime = new URL(url);
    if (!local && process.platform === "darwin") runtime.hostname = "host.docker.internal";
    const environment = Object.fromEntries(Object.entries({
      ...(local ? fixtures.environment : fixtures.runtimeEnvironment),
      DATABASE_URL: runtime.href, FOLD_APP_URL: origin.origin, FOLD_APP_SECRET: testAppSecret, ...bindings,
    }).filter(([, value]) => value !== undefined));
    if (local) {
      const env = { ...process.env };
      // Keep the standalone fixture isolated from the caller's managed bindings.
      delete env.NEANDER_AUTH_CREDENTIAL_MODE;
      delete env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER;
      delete env.NEANDER_AUTH_ACCOUNT_LINK_URL;
      delete env.NEANDER_PUBLISHED_RUNTIME_URL;
      delete env.NEANDER_STARTING_KEY_FILE;
      delete env.GOOGLE_APPLICATION_CREDENTIALS;
      child = spawn(process.execPath, [".next/standalone/server.js"], {
        stdio: "inherit", env: { ...env, ...environment, NODE_ENV: "production", PORT: origin.port, HOSTNAME: "127.0.0.1" },
      });
    } else {
      await writeFile(bundle, Object.entries(environment).map(([key, value]) => `${key}=${value}`).join("\n") + "\n", { mode: 0o644 });
      const networking = process.platform === "linux" ? ["--network", "host", "--env", `PORT=${origin.port}`] : ["--publish", `127.0.0.1:${origin.port}:8080`];
      const mounts = [];
      const shared = fixtures.sharedCredentials;
      if (bindings.NODE_EXTRA_CA_CERTS) {
        mounts.push("--mount", `type=bind,src=${shared.certificate},dst=/run/secrets/fold-test-ca.pem,readonly`,
          "--mount", `type=bind,src=${shared.startingKeyFile},dst=/run/secrets/fold-test-starting-key,readonly`);
      }
      if (bindings.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER === mountedPreviewHelper) {
        mounts.push("--mount", `type=bind,src=${previewHelper},dst=${mountedPreviewHelper},readonly`);
      }
      if (bindings.FOLD_RECOVERY_TEST_EVENTS) {
        mounts.push("--mount", `type=bind,src=${recoveryObserver},dst=/run/secrets/fold-test-recovery.cjs,readonly`,
          "--mount", `type=bind,src=${recoveryEvents},dst=${bindings.FOLD_RECOVERY_TEST_EVENTS}`);
      }
      await exec("docker", ["run", "--detach", "--name", name, "--mount",
        `type=bind,src=${bundle},dst=/run/secrets/neander_environment,readonly`, ...mounts, ...networking, image], { timeout: 60000 });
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
  async function verifyBuilder(url) {
    await run(process.execPath, ["scripts/test-builder.mjs", `--origin=${origin.origin}`], { env: fixtureEnv(url) });
  }
  async function json(response, status = 200) {
    assert.equal(response.status(), status, await response.text());
    return response.json();
  }

  try {
    await db.connect(); connected = true;
    fixtures = await startNativeFixtures({ withSharedCredentials: !builderOnly });
    const migrate = resolve(".neander/migrate.mjs");
    if (builderOnly) {
      const builder = await temporaryDb("builder");
      await run(process.execPath, [migrate], { env: fixtureEnv(builder) });
      await start(builder);
      await verifyBuilder(builder);
      return;
    }
    browser = await chromium.launch();

    const limits = await temporaryDb("submission_limits");
    const limitsEnv = fixtureEnv(limits);
    await run(process.execPath, [migrate], { env: limitsEnv });
    await run(process.execPath, ["--test", "scripts/template.test.mjs"], { env: limitsEnv });

    const empty = await temporaryDb("empty");
    await run(process.execPath, [migrate], { env: fixtureEnv(empty) });
    await start(empty);
    const favicon = await fetch(new URL("/favicon.ico", origin));
    assert.equal(favicon.status, 200);
    assert.match(favicon.headers.get("content-type") ?? "", /^image\/(x-icon|vnd\.microsoft\.icon)\b/);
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
        await settingsPage.getByRole("switch", { name: "Email me new responses" }).waitFor();
        for (const width of [1440, 375]) {
          await settingsPage.setViewportSize({ width, height: 812 });
          assert.ok(await settingsPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          await settingsPage.screenshot({ path: join(file, `form-settings-${width}.png`), fullPage: true });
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
    assert.match(await page.title(), /Form Builder/);
    await page.getByLabel("Email address", { exact: true }).fill("owner@fold.test");
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByRole("link", { name: "Customer feedback", exact: true }).waitFor();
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
    await verifyBuilder(databaseUrl);
    await run(process.execPath, ["scripts/test-sheets.mjs"], { env });
    for (const suite of ["builder", "response-navigation", "editor", "product-polish", "multi-page", "conditional", "work-is-kept"]) {
      await run(process.execPath, [`scripts/test-${suite}-browser.cjs`], { env });
    }
    const mailEnv = { ...env, FOLD_MAIL_RESTART_FILE: join(directory, "mail-restart.json") };
    await run(process.execPath, ["scripts/test-delivery-browser.cjs"], { env: mailEnv });
    await stop(); await start(databaseUrl);
    await run(process.execPath, ["scripts/test-delivery-browser.cjs", "--resume"], { env: mailEnv });

    const { port, certificate, startingKeyFile } = fixtures.sharedCredentials;
    const host = local ? "127.0.0.1" : new URL(fixtures.runtimeEnvironment.NEANDER_EMAIL_API_URL).hostname;
    const runtimeOrigin = `https://${host}:${port}`;
    const shared = {
      NEANDER_AUTH_CREDENTIAL_MODE: "app-pass",
      NEANDER_AUTH_ACCOUNT_LINK_URL: runtimeOrigin + "/cloud/auth/account-link",
      NEANDER_PUBLISHED_RUNTIME_URL: runtimeOrigin,
      NEANDER_STARTING_KEY_FILE: local ? startingKeyFile : "/run/secrets/fold-test-starting-key",
      NODE_EXTRA_CA_CERTS: local ? certificate : "/run/secrets/fold-test-ca.pem",
    };
    // The preload records only the outcome of each completed background task.
    await writeFile(recoveryObserver, `
      const { subscribe } = require("node:diagnostics_channel");
      const { appendFileSync } = require("node:fs");
      subscribe("fold:recovery:completed", ({ failed }) => {
        appendFileSync(process.env.FOLD_RECOVERY_TEST_EVENTS, failed ? "failed\\n" : "completed\\n");
      });
    `, { mode: 0o644 });
    const preview = local ? previewHelper : mountedPreviewHelper;
    const previewEndpoint = new URL("/fixture/preview-account-link",
      (local ? fixtures.environment : fixtures.runtimeEnvironment).NEANDER_EMAIL_API_URL);
    await writeFile(previewHelper, `
      exports.requestPreviewAccountLink = async (purpose, email) => {
        const response = await fetch(${JSON.stringify(previewEndpoint.href)}, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ purpose, email }),
          redirect: "error",
          signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) throw new Error("Preview fixture unavailable");
        const result = await response.json();
        return result.status === "no_action" ? null : result.code;
      };
    `, { mode: 0o644 });
    const previewBinding = { NEANDER_PREVIEW_ACCOUNT_LINK_HELPER: preview };
    for (const [scenario, bindings, observe] of [
      ["preview", previewBinding, true],
      ["missing-preview-helper", { NEANDER_PREVIEW_ACCOUNT_LINK_HELPER: preview + ".missing" }, true],
      ["app-pass", shared, true],
      ["wrong-origin", { ...shared, NEANDER_PUBLISHED_RUNTIME_URL: "https://wrong.example.invalid" }],
      ["missing-mode", { ...shared, ...previewBinding, NEANDER_AUTH_CREDENTIAL_MODE: undefined }],
      ["invalid-mode", { ...shared, ...previewBinding, NEANDER_AUTH_CREDENTIAL_MODE: "unsupported" }],
      ["retired-mode", { ...shared, ...previewBinding, NEANDER_AUTH_CREDENTIAL_MODE: "google-id-token" }],
      ["missing-key", { ...shared, ...previewBinding, NEANDER_STARTING_KEY_FILE: shared.NEANDER_STARTING_KEY_FILE + ".missing" }, true],
    ]) {
      await stop();
      if (observe) {
        await writeFile(recoveryEvents, "");
        // The image runs as an unprivileged user with a different UID.
        await chmod(recoveryEvents, 0o666);
      }
      await start(databaseUrl, observe ? {
        ...bindings,
        NODE_OPTIONS: `--require=${JSON.stringify(local ? recoveryObserver : "/run/secrets/fold-test-recovery.cjs")}`,
        FOLD_RECOVERY_TEST_EVENTS: local ? recoveryEvents : "/run/secrets/fold-test-recovery-events",
      } : bindings);
      await run(process.execPath, ["scripts/test-managed-account.mjs", scenario], {
        env: observe ? { ...env, FOLD_RECOVERY_TEST_EVENTS: recoveryEvents } : env,
      });
    }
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
