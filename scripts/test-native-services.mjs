// Official Auth emulator and a loopback SES protocol fixture. No cloud accounts.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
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

export async function startNativeFixtures() {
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
  let admin, mail;
  const close = async () => {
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
    const events = [];
    let mode = "ok";
    mail = createServer(async (request, response) => {
      if (request.url === "/fixture/events" && request.method === "GET") {
        return response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(events));
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const data = JSON.parse(Buffer.concat(chunks).toString() || "{}");
      if (request.url === "/fixture/mode" && request.method === "POST") {
        mode = data.mode;
        return response.writeHead(204).end();
      }
      if (request.url !== "/v2/email/outbound-emails" || request.method !== "POST") return response.writeHead(404).end();
      assert.match(request.headers.authorization ?? "", /AWS4-HMAC-SHA256 Credential=fold-test-only\//);
      assert.equal(data.ConfigurationSetName, "fold-test-configuration");
      assert.equal(data.FromEmailAddress, "Fold <fold-test@example.invalid>");
      const id = randomUUID();
      const message = { to: data.Destination.ToAddresses, subject: data.Content.Simple.Subject.Data, text: data.Content.Simple.Body.Text.Data };
      const action = message.subject === "New Fold response" ? mode : "ok";
      events.push({ message, outcome: action === "rejected" ? "rejected" : "accepted" });
      if (action === "lost") return request.socket.destroy();
      if (action === "rejected") {
        return response.writeHead(400, { "content-type": "application/json", "x-amzn-requestid": id })
          .end(JSON.stringify({ __type: "MessageRejected", message: "Synthetic rejection" }));
      }
      return response.writeHead(200, { "content-type": "application/json", "x-amzn-requestid": id }).end(JSON.stringify({ MessageId: id }));
    });
    const mailPort = await listen(mail);
    const address = "http://127.0.0.1:" + mailPort;
    const environment = {
      NEANDER_AUTH_PROJECT_ID: projectId, NEANDER_AUTH_TENANT_ID: tenant.tenantId,
      NEANDER_AUTH_API_KEY: "fold-emulator-only", FIREBASE_AUTH_EMULATOR_HOST: emulated,
      AWS_REGION: "us-east-1", AWS_ACCESS_KEY_ID: "fold-test-only", AWS_SECRET_ACCESS_KEY: "fold-test-only",
      AWS_SES_CONFIGURATION_SET: "fold-test-configuration", NEANDER_EMAIL_FROM: "Fold <fold-test@example.invalid>",
      FOLD_TEST_SES_ENDPOINT: address,
    };
    const host = process.platform === "darwin" ? "host.docker.internal" : "127.0.0.1";
    return { environment, runtimeEnvironment: { ...environment, FIREBASE_AUTH_EMULATOR_HOST: `${host}:${authPort}`,
      FOLD_TEST_SES_ENDPOINT: `http://${host}:${mailPort}` }, mail: address, close };
  } catch (error) { await close(); throw error; }
}
