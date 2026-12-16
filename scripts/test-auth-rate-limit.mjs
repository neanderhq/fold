import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";

const rateId = (key) => "fold-rate:" + createHash("sha256").update(key).digest("hex");

// The production suite supplies a freshly migrated database and a runtime
// configured to admit three requests per deployment window.
export async function verifyAuthRateLimit(origin, connectionString) {
  const database = new URL(connectionString);
  assert.ok(["127.0.0.1", "localhost"].includes(database.hostname));
  assert.match(database.pathname, /^\/fold_auth_limits_[a-f0-9]{12}$/);
  const db = new pg.Client({ connectionString });
  await db.connect();
  const marker = randomUUID();
  const email = (label) => `${label}-${marker}@example.invalid`;
  const signInKey = (label) => rateId(`auth:sign-in/email:${email(label)}`);
  const signUpKey = (label) => rateId(`auth:sign-up/email:${email(label)}`);
  const callerKey = (address) => rateId(`auth:caller:${address}`);
  const deployment = rateId("auth:deployment");
  const account = signInKey("limited-account");
  const stale = signInKey("stale");
  const unrelated = "fictional-verification-" + marker;
  const unrelatedWithRateId = rateId("fictional-verification-" + marker);

  async function seed(id, identifier, value, lifetime) {
    await db.query(`INSERT INTO verification (id, identifier, value, expires_at)
      VALUES ($1, $2, $3, timezone('UTC', CURRENT_TIMESTAMP) + $4 * INTERVAL '1 second')`,
    [id, identifier, value, lifetime]);
  }
  async function value(id) {
    return (await db.query("SELECT value FROM verification WHERE id = $1", [id])).rows[0]?.value;
  }
  async function rowCount() {
    return (await db.query("SELECT count(*)::int AS count FROM verification")).rows[0].count;
  }
  async function request(label, address, action = "sign-in") {
    const response = await fetch(new URL(`/api/auth/${action}/email`, origin), {
      method: "POST",
      headers: { origin: origin.origin, "content-type": "application/json", "x-forwarded-for": address },
      body: JSON.stringify({ email: email(label), password: "Fictional Fold rate limit fixture!", name: "Fictional owner" }),
    });
    await response.arrayBuffer();
    return response.status;
  }

  try {
    const limitedCaller = callerKey("192.0.2.1");
    await seed(limitedCaller, limitedCaller, "30", 3600);
    await seed(account, account, "10", 3600);
    await seed(stale, stale, "2", -1);
    await seed(unrelated, unrelated, "verification-code", -1);
    await seed(unrelatedWithRateId, unrelated, "another-verification-code", -1);

    assert.equal(await request("limited-caller", "198.51.100.1, 192.0.2.1"), 429);
    assert.equal(await value(signInKey("limited-caller")), undefined);
    assert.equal(await value(deployment), undefined, "A throttled caller leaves the deployment budget available");
    assert.equal(await request("limited-account", "192.0.2.2"), 429);
    assert.equal(await value(account), "11", "The pre-existing account throttle still applies");
    assert.equal(await value(stale), undefined, "The sweep prunes a legacy limiter key");

    const before = await rowCount();
    const attempts = [3, 4, 5];
    const results = await Promise.all(attempts.map(n => request(`sign-in-${n}`, `192.0.2.${n}`)));
    assert.deepEqual([...results].sort(), [401, 401, 429], "Concurrent requests share the remaining budget");
    const expired = [];
    for (const [index, n] of attempts.entries()) {
      const id = signInKey(`sign-in-${n}`);
      if (results[index] === 429) {
        assert.equal(await value(id), undefined, "A rejected sign-in allocates no address counter");
        assert.equal(await value(callerKey(`192.0.2.${n}`)), undefined);
      } else {
        assert.equal(await value(id), "1");
        expired.push(id, callerKey(`192.0.2.${n}`));
      }
    }
    assert.equal(await request("sign-up", "192.0.2.6", "sign-up"), 429);
    assert.equal(await value(signUpKey("sign-up")), undefined, "Signup shares the deployment budget");
    assert.equal(await value(callerKey("192.0.2.6")), undefined);
    assert.equal(await rowCount(), before + 4, "Only the two admitted requests allocate caller and address counters");

    // Simulate expired windows with PostgreSQL fixture timestamps.
    await db.query(`UPDATE verification SET expires_at = timezone('UTC', CURRENT_TIMESTAMP) - INTERVAL '1 second'
      WHERE id = ANY($1::text[])`, [[deployment, ...expired]]);
    assert.equal(await request("sign-up", "192.0.2.6", "sign-up"), 200);
    assert.equal(await value(deployment), "1");
    assert.equal(await value(signUpKey("sign-up")), "1");
    for (const id of expired) assert.equal(await value(id), undefined);
    assert.equal(await value(account), "11");
    assert.equal(await value(limitedCaller), "30");
    assert.equal(await value(unrelated), "verification-code");
    assert.equal(await value(unrelatedWithRateId), "another-verification-code");
    console.log("FOLD_AUTH_RATE_LIMIT_PASSED: caller limit, deployment admission, account throttling and scoped expiry");
  } finally {
    await db.end();
  }
}
