// Official Auth emulator and a loopback managed email API fixture. No cloud accounts.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

const require = createRequire(import.meta.url);
async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}
async function unusedPort() {
  const server = createServer();
  const port = await listen(server);
  await new Promise(resolve => server.close(resolve));
  return port;
}

export async function startNativeFixtures({ withSharedCredentials = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "fold-managed-test-"));
  const [authPort, hubPort, logPort] = await Promise.all([unusedPort(), unusedPort(), unusedPort()]);
  const projectId = "demo-fold-" + randomUUID().slice(0, 8);
  const config = join(directory, "firebase.json");
  await writeFile(config, JSON.stringify({ emulators: {
    auth: { host: "127.0.0.1", port: authPort }, hub: { host: "127.0.0.1", port: hubPort },
    logging: { host: "127.0.0.1", port: logPort }, ui: { enabled: false },
  } }));
  const authProcess = spawn(process.execPath, [require.resolve("firebase-tools/lib/bin/firebase.js"), "emulators:start",
    "--only", "auth", "--project", projectId, "--config", config], {
    cwd: directory, env: { ...process.env, CI: "true", FIREBASE_CLI_DISABLE_UPDATE_CHECK: "true" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let diagnostic = "";
  for (const stream of [authProcess.stdout, authProcess.stderr]) {
    stream.on("data", chunk => { diagnostic = (diagnostic + chunk).slice(-2500); });
  }
  const prior = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  let admin, mail, secure;
  const close = async () => {
    if (secure?.listening) await new Promise(resolve => secure.close(resolve));
    if (mail?.listening) await new Promise(resolve => mail.close(resolve));
    if (admin) await deleteApp(admin);
    if (prior === undefined) delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
    else process.env.FIREBASE_AUTH_EMULATOR_HOST = prior;
    if (authProcess.exitCode === null) { authProcess.kill("SIGINT"); await once(authProcess, "exit"); }
    await rm(directory, { recursive: true, force: true });
  };
  try {
    const emulated = "127.0.0.1:" + authPort;
    let ready = false;
    for (let index = 0; index < 120; index++) {
      if (authProcess.exitCode !== null) throw new Error("Auth emulator exited: " + diagnostic);
      try {
        if ((await fetch(`http://${emulated}/emulator/v1/projects/${projectId}/config`)).ok) { ready = true; break; }
      } catch {}
      await delay(250);
    }
    assert.ok(ready, "Official Firebase Auth emulator must accept its normal API");
    process.env.FIREBASE_AUTH_EMULATOR_HOST = emulated;
    admin = initializeApp({ projectId }, projectId);
    const manager = getAuth(admin).tenantManager();
    const tenant = await manager.createTenant({ displayName: "Fold isolated verification", emailSignInConfig: { enabled: true, passwordRequired: true } });
    const auth = manager.authForTenant(tenant.tenantId);
    const events = [], requests = [], receipts = new Map();
    const cancellationModes = new Map();
    const accountRequests = [];
    const fixtureGates = new Map();
    async function pauseFixture(stage, target) {
      const gate = fixtureGates.get(stage);
      if (!gate || gate.target !== target) return;
      gate.entered = true;
      await Promise.race([gate.released.promise, delay(8000, undefined, { ref: false })]);
    }
    const accountLinkPath = "/cloud/auth/account-link";
    const startingKey = withSharedCredentials ? randomBytes(32).toString("base64url") : null;
    const credentialCalls = { metadata: 0, preview: 0, appPass: 0, redirect: 0, unexpected: 0 };
    let mode = "ok";
    let linkMode = "issue";
    const write = (response, status, data) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
    const handler = async (request, response) => {
      if (request.url === "/fixture/events") return write(response, 200, events);
      if (request.url === "/fixture/requests") return write(response, 200, requests);
      if (request.url === "/fixture/account-links") return write(response, 200, accountRequests);
      if (request.url === "/fixture/account-link-credentials") return write(response, 200, credentialCalls);
      const url = new URL(request.url, "http://127.0.0.1");
      if (url.pathname.startsWith("/computeMetadata/")) {
        credentialCalls.metadata++;
        return write(response, 500, {});
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString();
      const data = JSON.parse(body || "{}");
      const gateStage = /^\/fixture\/recovery-gates\/(issuer|mail)$/.exec(url.pathname)?.[1]
        ?? /^\/fixture\/alert-gates\/(status)$/.exec(url.pathname)?.[1];
      if (gateStage) {
        if (request.method === "GET") return write(response, 200, { entered: fixtureGates.get(gateStage)?.entered ?? false });
        if (request.method === "PUT") {
          fixtureGates.set(gateStage, { target: data.key ?? data.recipient, entered: false, released: Promise.withResolvers() });
          return response.writeHead(204).end();
        }
        if (request.method === "DELETE") {
          fixtureGates.get(gateStage)?.released.resolve();
          fixtureGates.delete(gateStage);
          return response.writeHead(204).end();
        }
      }
      if (request.url === "/fixture/account-link-mode" && request.method === "POST") {
        linkMode = data.mode;
        return response.writeHead(204).end();
      }
      if (url.pathname === "/fixture/account-link-redirect") {
        credentialCalls.redirect++;
        return write(response, 500, {});
      }
      const preview = url.pathname === "/fixture/preview-account-link";
      if ((url.pathname === accountLinkPath || preview) && request.method === "POST") {
        if (preview) {
          credentialCalls.preview++;
          assert.equal(request.headers.authorization, undefined);
        } else if (request.socket.encrypted) {
          credentialCalls.appPass++;
          assert.ok(request.headers.authorization === `Bearer ${startingKey}`, "Require the synthetic starting key over HTTPS");
        } else {
          credentialCalls.unexpected++;
          return write(response, 403, {});
        }
        assert.deepEqual(Object.keys(data).sort(), ["email", "purpose"]);
        assert.equal(data.purpose, "reset");
        accountRequests.push(data);
        if (linkMode === "unavailable") return write(response, 503, { status: "unavailable" });
        if (linkMode === "redirect") return response.writeHead(307, { location: "/fixture/account-link-redirect" }).end();
        if (linkMode === "no_action") return write(response, 200, { status: "no_action" });
        await pauseFixture("issuer", data.email);
        const link = new URL(await auth.generatePasswordResetLink(data.email));
        return write(response, 200, { status: "issued", code: link.searchParams.get("oobCode") });
      }
      if (request.url === "/fixture/mode" && request.method === "POST") {
        mode = data.mode;
        return response.writeHead(204).end();
      }
      if (request.url === "/fixture/settle" && request.method === "POST") {
        const saved = receipts.get(data.key);
        assert.ok(saved);
        saved.receipt = data.status === "accepted" ? { status: "accepted", provider_message_id: randomUUID() } : { status: data.status };
        return response.writeHead(204).end();
      }
      if (request.url === "/fixture/cancellation" && request.method === "POST") {
        cancellationModes.set(data.key, data.mode);
        return response.writeHead(204).end();
      }
      const [, key] = /^\/v1\/send\/([A-Za-z0-9._:~-]+)$/.exec(request.url) ?? [];
      const isRead = request.method === "GET" && key;
      const isCancellation = request.method === "DELETE" && key;
      if (!isRead && !isCancellation && (request.url !== "/v1/send" || request.method !== "POST")) return write(response, 404, {});
      const signature = request.headers.authorization ?? "";
      assert.match(signature, /AWS4-HMAC-SHA256 Credential=fold-test-only\/\d{8}\/us-east-1\/execute-api\/aws4_request/);
      if (isRead) {
        requests.push({ method: "GET", key });
        await pauseFixture("status", key);
        const saved = receipts.get(key);
        return write(response, saved ? 200 : 404, saved?.receipt ?? {});
      }
      if (isCancellation) {
        requests.push({ method: "DELETE", key });
        const cancellation = cancellationModes.get(key);
        if (cancellation === "absent") return write(response, 404, { message: "Not Found" });
        if (cancellation === "denied") return write(response, 403, { message: "Forbidden" });
        if (cancellation === "malformed") return write(response, 200, { status: "queued" });
        const saved = receipts.get(key);
        if (!saved) return write(response, 404, { error: "Unknown send attempt" });
        if (saved.receipt.status === "queued") saved.receipt = { status: "cancelled" };
        return write(response, saved.receipt.status === "cancelled" ? 200 : 409, saved.receipt);
      }
      const sendKey = request.headers["idempotency-key"];
      assert.match(sendKey, /^fold-[A-Za-z0-9-]+$/);
      assert.match(signature, /SignedHeaders=[^,]*idempotency-key/);
      assert.match(data.to, /@/);
      assert.equal(typeof data.subject, "string");
      assert.equal(typeof data.text, "string");
      assert.equal(typeof data.html, "string");
      assert.deepEqual(Object.keys(data).sort(), ["html", "subject", "text", "to"]);
      requests.push({ method: "POST", key: sendKey, body });
      await pauseFixture("mail", data.to);
      const prior = receipts.get(sendKey);
      if (prior) return prior.body === body ? write(response, 200, prior.receipt) : write(response, 409, {});
      const action = mode;
      if (action === "drop") return request.socket.destroy();
      if (action === "conflict") return write(response, 409, {});
      const receipt = action === "rejected" ? { status: "rejected", error_code: "MessageRejected" }
        : action === "lost" ? { status: "uncertain", retry_at: Math.floor(Date.now() / 1000) + 120 }
        : action === "queued" ? { status: "queued" }
        : action === "expired" ? { status: "expired" }
        : { status: "accepted", provider_message_id: randomUUID() };
      receipts.set(sendKey, { body, receipt });
      events.push({ key: sendKey, message: { ...data, to: [data.to] }, status: receipt.status });
      if (action === "lost") return request.socket.destroy();
      if (action === "malformed") return write(response, 200, { status: "accepted" });
      return write(response, 202, { status: "queued" });
    };
    mail = createServer(handler);
    const mailPort = await listen(mail);
    const address = "http://127.0.0.1:" + mailPort;
    let sharedCredentials;
    if (startingKey) {
      const certificate = join(directory, "account-link-ca.pem");
      const tlsKey = join(directory, "account-link-tls.key");
      const startingKeyFile = join(directory, "starting-key");
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
        "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1,DNS:host.docker.internal",
        "-keyout", tlsKey, "-out", certificate], { stdio: "ignore" });
      await writeFile(startingKeyFile, startingKey + "\n", { mode: 0o644 });
      secure = createSecureServer({ key: await readFile(tlsKey), cert: await readFile(certificate) }, handler);
      sharedCredentials = { port: await listen(secure), certificate, startingKeyFile };
    }
    const environment = {
      NEANDER_AUTH_PROJECT_ID: projectId, NEANDER_AUTH_TENANT_ID: tenant.tenantId,
      NEANDER_AUTH_API_KEY: "fold-emulator-only", FIREBASE_AUTH_EMULATOR_HOST: emulated,
      AWS_REGION: "us-east-1", AWS_ACCESS_KEY_ID: "fold-test-only", AWS_SECRET_ACCESS_KEY: "fold-test-only",
      NEANDER_EMAIL_API_URL: address,
      GCE_METADATA_HOST: `127.0.0.1:${mailPort}`, METADATA_SERVER_DETECTION: "assume-present",
    };
    const host = process.platform === "darwin" ? "host.docker.internal" : "127.0.0.1";
    return { environment, runtimeEnvironment: { ...environment, FIREBASE_AUTH_EMULATOR_HOST: `${host}:${authPort}`,
      NEANDER_EMAIL_API_URL: `http://${host}:${mailPort}`, GCE_METADATA_HOST: `${host}:${mailPort}` }, mail: address, sharedCredentials, close };
  } catch (error) { await close(); throw error; }
}
