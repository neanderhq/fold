const assert = require("node:assert/strict");
const { mkdirSync, writeFileSync } = require("node:fs");
const { basename, join } = require("node:path");
const { Client } = require("pg");
const { chromium } = require("playwright");

const origin = process.env.FOLD_APP_URL;
const database = process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL;
assert.equal(process.env.DATABASE_URL, database);
for (const value of [origin, database]) assert.ok(["127.0.0.1", "localhost"].includes(new URL(value).hostname));

async function main() {
  const browser = await chromium.launch();
  const db = new Client({ connectionString: database });
  await db.connect();
  const artifacts = process.env.FOLD_FIRST_USE_ARTIFACTS;
  if (artifacts) mkdirSync(artifacts, { recursive: true });
  const context = options => browser.newContext({ baseURL: origin, ...options });
  const owner = await context({ viewport: { width: 1440, height: 920 }, ...(artifacts ? { recordVideo: { dir: artifacts, size: { width: 1440, height: 920 } } } : {}) });
  const respondent = await context({ viewport: { width: 375, height: 812 }, ...(artifacts ? { recordVideo: { dir: artifacts, size: { width: 375, height: 812 } } } : {}) });
  const moments = [];
  let ownerStart, respondentStart;
  async function capture(page, name) {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name);
    if (artifacts) {
      await page.screenshot({ path: join(artifacts, name + ".png"), animations: "disabled" });
      const actor = page.context() === owner ? "owner" : "respondent";
      const since = actor === "owner" ? ownerStart : respondentStart;
      moments.push({ actor, name, at: (Date.now() - since) / 1000 });
      await new Promise(resolve => setTimeout(resolve, 1400));
    }
  }
  async function size(table) { return (await db.query("SELECT count(*)::int AS count FROM " + table)).rows[0].count; }
  try {
    for (const table of ['"user"', 'workspaces', 'forms', 'responses']) assert.equal(await size(table), 0);
    const page = await owner.newPage();
    ownerStart = Date.now();
    await page.goto("/");
    await page.getByRole("heading", { name: "Welcome back" }).waitFor();
    await capture(page, "00-entry");
    await page.getByRole("button", { name: "Create an account" }).press("Enter");
    await page.getByLabel("Your name").fill("Avery Lane");
    await page.getByLabel("Email", { exact: true }).fill("avery@harbor-workshop.example");
    await page.getByLabel("Password", { exact: true }).fill("Fictional Fold password!");
    assert.equal(await page.getByLabel("Email", { exact: true }).getAttribute("data-slot"), "input");
    assert.equal(await page.getByRole("button", { name: "Create your workspace" }).getAttribute("data-slot"), "button");
    await capture(page, "01-owner-signup");
    await page.getByRole("button", { name: "Create your workspace" }).press("Enter");
    await page.getByRole("heading", { name: "Your first form starts here" }).waitFor();
    await capture(page, "02-empty-workspace");
    assert.equal(await size('workspaces'), 1);
    await page.getByRole("button", { name: "Create a form", exact: true }).click();
    await page.getByRole("button", { name: /Blank form/ }).click();
    await page.getByLabel("Form title").fill("Harbor workshop registration");
    async function add(type) {
      await page.getByRole("button", { name: "Add block", exact: true }).click();
      await page.getByRole("button", { name: type, exact: true }).click();
    }
    await add("Single choice");
    const blocks = page.locator("[data-block-id]");
    const chooser = blocks.nth(1);
    await chooser.locator("textarea.fold-inline-question").fill("Need dietary accommodations?");
    await chooser.getByLabel("Option 1", { exact: true }).fill("Yes");
    await chooser.getByLabel("Option 2", { exact: true }).fill("No");
    await add("Long text");
    const follow = blocks.nth(2);
    await follow.locator("textarea.fold-inline-question").fill("Dietary details");
    const required = follow.getByRole("switch", { name: "Required question" });
    if (await required.getAttribute("aria-checked") === "false") await required.click();
    await follow.locator("summary").filter({ hasText: /^Visibility/ }).press("Enter");
    const controllerId = await chooser.getAttribute("data-block-id");
    await follow.getByLabel("Show this question when").selectOption(controllerId);
    await follow.getByLabel("Answer is", { exact: true }).selectOption("Yes");
    await page.getByRole("status", { name: "Draft save status" }).getByText("All changes saved", { exact: true }).waitFor();
    await capture(page, "03-conditional-draft");
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    const link = page.getByRole("link", { name: "Open live form" });
    const publicUrl = await link.getAttribute("href");
    assert.ok(publicUrl?.startsWith(origin + "/f/"));
    await capture(page, "04-published-share");
    const formId = new URL(publicUrl).pathname.split("/").at(-1);
    const visitor = await respondent.newPage();
    respondentStart = Date.now();
    assert.equal((await respondent.request.get("/api/forms/" + formId + "/responses")).status(), 401);
    await visitor.goto(publicUrl);
    const defaultQuestion = visitor.getByLabel("Your question", { exact: false }).first();
    await defaultQuestion.fill("Harbor visitor");
    const yes = visitor.getByRole("radio", { name: "Yes", exact: true });
    const details = visitor.getByLabel("Dietary details", { exact: false });
    assert.equal(await details.count(), 0);
    await yes.press("Space");
    await yes.press("Tab");
    assert.equal(await details.evaluate(input => input === document.activeElement), true);
    await visitor.getByRole("button", { name: "Submit", exact: true }).press("Enter");
    assert.equal(await details.getAttribute("aria-invalid"), "true");
    assert.equal(await size("responses"), 0);
    await capture(visitor, "05-respondent-validation-phone");
    await details.fill("Gluten-free meal, please");
    await visitor.getByRole("button", { name: "Submit", exact: true }).press("Enter");
    await visitor.locator('[data-submission-state="submitted"]').getByRole('heading').waitFor();
    await capture(visitor, "06-respondent-success-phone");
    assert.equal(await size("responses"), 1);
    const [stored] = await (await owner.request.get("/api/forms/" + formId + "/responses")).json();
    assert.ok(Object.values(stored.answers).includes("Gluten-free meal, please"));
    const stranger = await context({});
    try {
      const registration = await stranger.request.post("/api/auth/sign-up/email", { headers: { origin }, data: {
        name: "Casey Guest", email: "casey@harbor-workshop.example", password: "Different fictional password!",
      } });
      assert.equal(registration.status(), 200, await registration.text());
      assert.equal((await stranger.request.get("/api/forms/" + formId + "/responses/" + stored.id)).status(), 404);
    } finally { await stranger.close(); }
    await page.goto("/forms/" + formId + "/responses?response=" + stored.id);
    await page.getByText("Gluten-free meal, please", { exact: true }).last().waitFor();
    await page.reload();
    await page.getByText("Gluten-free meal, please", { exact: true }).last().waitFor();
    await capture(page, "07-owner-response-after-reload");
    if (artifacts) {
      const recordings = { owner: basename(await page.video().path()), respondent: basename(await visitor.video().path()) };
      writeFileSync(join(artifacts, "walkthrough.json"), JSON.stringify({ recordings, moments }, null, 2) + "\n");
    }

    await page.goto("/forms/" + formId);
    await add("Number");
    const nights = blocks.nth(3);
    await nights.getByLabel("Question", { exact: true }).fill("Nights");
    const limits = nights.locator("summary").filter({ hasText: /^Number limits/ });
    await limits.press("Enter");
    await nights.getByLabel("Minimum", { exact: true }).fill("1");
    assert.equal(await nights.getByLabel("Maximum", { exact: true }).inputValue(), "");
    await limits.press("Enter");
    await limits.getByText("Minimum 1", { exact: true }).waitFor();
    await add("Number");
    await blocks.nth(4).getByLabel("Question", { exact: true }).fill("Adjustment");

    const preview = page.getByRole("region", { name: "Draft preview" });
    await preview.getByLabel(/^Your question/).fill("Harbor visitor");
    await preview.getByRole("radio", { name: "No", exact: true }).click();
    const nightsInput = preview.getByRole("spinbutton", { name: /^Nights/ });
    const adjustment = preview.getByRole("spinbutton", { name: /^Adjustment/ });
    assert.equal(await nightsInput.getAttribute("min"), "1");
    assert.equal(await nightsInput.getAttribute("max"), null);
    assert.notEqual(await adjustment.getAttribute("required"), null);
    assert.equal(await adjustment.getAttribute("min"), null);
    assert.equal(await adjustment.getAttribute("max"), null);
    await adjustment.fill("-1");
    await nightsInput.fill("0");
    const testSubmission = preview.getByRole("button", { name: "Test submission", exact: true });
    await testSubmission.click();
    await preview.getByRole("alert").waitFor();
    assert.equal(await nightsInput.getAttribute("aria-invalid"), "true");
    assert.equal(await nightsInput.evaluate(input => input.validity.rangeUnderflow), true);
    await nightsInput.fill("1");
    assert.equal(await adjustment.inputValue(), "-1");
    await testSubmission.click();
    await preview.locator('[data-submission-state="preview"]').getByRole('heading').waitFor();
    assert.equal(await size("responses"), 1);
    console.log("FOLD_FIRST_USE_PASSED: empty DB, first owner, public submission, private reopen, minimum-only validation and required unbounded negative preview answer");
  } finally {
    await owner.close(); await respondent.close();
    await browser.close(); await db.end();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
