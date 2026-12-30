const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const { Client } = require('pg');

const origin = process.env.FOLD_APP_URL;
const database = new URL(process.env.DATABASE_URL);
assert.ok(['localhost', '127.0.0.1'].includes(database.hostname) && process.env.DATABASE_URL === process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL, 'Fixture cleanup is local-only.');
const marker = randomUUID();
const owners = ['a', 'b'].map(label => ({ label, email: `builder-browser-${label}-${marker}@example.invalid`, password: `Browser-${marker}` }));
const output = path.resolve('.cache/browser-gate', `builder-${Date.now()}`);
fs.mkdirSync(output, { recursive: true });
const report = { marker, checks: [], timings: [], screenshots: [], errors: [], frameworkErrors: [], failedRequests: [], failures: [] };
const expectedNotFoundUrls = new Set();
let browser;
let activePage;
const passed = (name) => { report.checks.push(name); console.log(`PASS ${name}`); };
async function shot(page, name) {
  activePage = page;
  const filename = path.join(output, `${name}.png`);
  await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: 'instant' }));
  await page.screenshot({ path: filename, fullPage: true });
  const png = fs.readFileSync(filename);
  assert.equal(png.readUInt32BE(16), page.viewportSize().width);
  const size = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }));
  assert.ok(size.scroll <= size.width, `${name}: overflow ${JSON.stringify(size)}`);
  report.screenshots.push({ filename, viewport: page.viewportSize(), width: png.readUInt32BE(16), height: png.readUInt32BE(20) });
  passed(`${name}: correct screenshot width, no horizontal overflow`);
}
async function api(page, pathname, method = 'GET', body) {
  activePage = page;
  return page.evaluate(async ({ pathname, method, body }) => {
    const response = await fetch(pathname, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  }, { pathname, method, body });
}
async function chooseDate(page, label, day, nextMonth = false) {
  await page.getByRole('button', { name: new RegExp(`^${label}: `) }).click();
  if (nextMonth) await page.getByRole('button', { name: /next month/i }).click();
  await page.locator(`[data-slot="popover-content"][data-state="open"] [role="gridcell"][data-day="${day}"] button`).click();
}

async function authenticate(page, owner, signup) {
  activePage = page;
  await page.goto(origin);
  await page.getByRole('heading', { name: 'Welcome back' }).waitFor();
  if (signup) {
    await page.getByRole('button', { name: 'Create an account', exact: true }).click();
    await page.getByLabel('Your name', { exact: true }).fill(`Synthetic owner ${owner.label}`);
  }
  await page.getByLabel('Email address', { exact: true }).fill(owner.email);
  await page.getByLabel('Password', { exact: true }).fill(owner.password);
  const start = performance.now();
  await page.getByRole('button', { name: signup ? 'Create account' : 'Sign in', exact: true }).click();
  await page.getByRole('heading', { name: 'Active forms', exact: true }).waitFor();
  report.timings.push({ operation: signup ? 'signup' : 'login', owner: owner.label, ms: Math.round(performance.now() - start) });
  passed(`${owner.label}: ${signup ? 'signup' : 'login'}`);
}
const listed = (page, text) => page.getByRole('columnheader', { name: text, exact: true }).waitFor();
async function openResponse(page, picture) {
  await page.getByRole('button', { name: /^=Synthetic/ }).click();
  const drawer = page.locator('[data-drawer]');
  await drawer.getByText('Your name', { exact: true }).waitFor();
  if (picture) await shot(page, picture);
  await page.keyboard.press('Escape');
  await drawer.waitFor({ state: 'hidden' });
}
const tab = (page, name) => page.getByRole('navigation', { name: 'Form', exact: true }).getByRole('link', { name, exact: true }).locator('visible=true').click();
async function rowAction(page, title, action) {
  await page.getByRole('button', { name: `More actions for ${title}`, exact: true }).click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
  await page.locator('[role=menu]').waitFor({ state: 'detached' });
}
async function create(page, title) {
  activePage = page;
  const start = performance.now();
  await page.getByRole('button', { name: 'New form', exact: true }).first().click();
  await page.getByRole('button', { name: /^Blank form/ }).click();
  await page.getByLabel('Form title', { exact: true }).waitFor();
  report.timings.push({ operation: 'New form', ms: Math.round(performance.now() - start) });
  const id = new URL(page.url()).pathname.split('/')[2];
  await page.getByLabel('Form title', { exact: true }).fill(title);
  await page.locator('#question').fill('Your name');
  return id;
}
async function choose(page, label, option) {
  if (typeof page.goto === 'function') activePage = page;
  await page.getByRole('combobox', { name: label, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}
async function builderView(page, view) {
  activePage = page;
  // Questions and Settings have an address each. The preview takes turns with them on a phone and stands beside them otherwise.
  const views = page.getByRole('group', { name: 'Builder view', exact: true });
  if (view !== 'Preview') await views.getByRole('link', { name: view === 'Edit' ? 'Questions' : view, exact: true }).click();
  else if (await views.getByRole('button', { name: view, exact: true }).isVisible()) await views.getByRole('button', { name: view, exact: true }).click();
}
async function save(page) {
  activePage = page;
  await page.getByRole('status', { name: 'Draft save status', exact: true }).getByText('All changes saved', { exact: true }).waitFor();
}
async function publish(page) {
  activePage = page;
  await save(page);
  const again = await page.getByRole('button', { name: 'Publish changes', exact: true }).count();
  await page.getByRole('button', { name: /^Publish( changes)?$/ }).click();
  if (again) await page.getByText('Your changes are live.', { exact: true }).waitFor();
  else await page.getByRole('dialog', { name: 'Share your form', exact: true }).waitFor();
}
async function answerFields(page, schema, prefix = '') {
  const blocks = schema.blocks || [schema.question];
  for (const block of blocks) {
    const selector = `[id="${prefix}${block.id}"]`;
    if (block.type === 'short_text') await page.locator(selector).fill('=Synthetic, "customer"');
    if (block.type === 'long_text') await page.locator(selector).fill('Fictional detailed feedback\nSecond line.');
    if (block.type === 'email') await page.locator(selector).fill('fictional@example.invalid');
    if (block.type === 'number') await page.locator(selector).fill('2.5');
    if (block.type === 'date') await page.locator(selector).fill('2026-11-12');
    if (block.type === 'single_choice' || block.type === 'rating') await page.locator(`[id="${prefix}${block.id}-0"]`).click();
    if (block.type === 'multi_choice') { await page.locator(`[id="${prefix}${block.id}-0"]`).click(); await page.locator(`[id="${prefix}${block.id}-1"]`).click(); }
    if (block.type === 'dropdown') await choose(page, block.label, block.options[0]);
    if (block.type === 'consent') await page.locator(selector).click();
  }
}
(async () => {
  try {
    browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {}) });
    for (const size of [{ name: 'desktop', width: 1440, height: 1000 }, { name: 'mobile', width: 390, height: 844 }]) {
      const contexts = await Promise.all([0, 1, 2].map(() => browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: 1, extraHTTPHeaders: { 'x-forwarded-for': `2001:db8:${randomUUID().slice(0,4)}::1` } })));
      const pages = await Promise.all(contexts.map(context => context.newPage()));
      for (const page of pages) {
        page.setDefaultTimeout(15000);
        page.on('pageerror', error => {
          const record = { url: page.url(), message: error.message, stack: error.stack };
          if (expectedNotFoundUrls.has(page.url()) && error.message.includes("cannot have a negative time stamp") && error.stack?.includes('flushComponentPerformance')) report.frameworkErrors.push(record);
          else report.errors.push(record);
        });
        page.on('requestfailed', request => { if (request.failure()?.errorText !== 'net::ERR_ABORTED') report.failedRequests.push({ url: request.url(), error: request.failure()?.errorText }); });
      }
      const [owner, other, anonymous] = pages;
      const previewPosts = [];
      owner.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname.startsWith('/api/public/forms/')) previewPosts.push(request.url()); });
      await authenticate(owner, owners[0], size.name === 'desktop');
      await authenticate(other, owners[1], size.name === 'desktop');
      const formId = await create(owner, `Synthetic all-fields ${size.name}`);
      const initialDraft = (await api(owner, `/api/forms/${formId}`)).data.draft;
      const originalQuestionId = (initialDraft.blocks || [initialDraft.question])[0].id;
      await choose(owner, 'Type of question 1', 'Long text');
      await choose(owner, 'Type of question 1', 'Short text');
      await owner.getByRole('switch', { name: 'Required question', exact: true }).click();
      assert.equal(await owner.getByRole('switch').getAttribute('aria-checked'), 'false');
      await owner.getByRole('switch', { name: 'Required question', exact: true }).click();
      await owner.getByLabel('Form title', { exact: true }).focus();
      await owner.keyboard.press('Tab');
      assert.equal(await owner.evaluate(() => document.activeElement.id), 'form-description');
      passed(`${size.name}: field type editing, required toggle, keyboard focus`);
      const secondId = await create(other, `Synthetic second owner ${size.name}`);
      await save(other); await publish(other);
      const secondForm = (await api(other, `/api/forms/${secondId}`)).data;
      activePage = anonymous;
      await anonymous.goto(`${origin}/f/${secondId}`);
      await anonymous.getByRole('button', { name: 'Submit', exact: true }).waitFor();
      await answerFields(anonymous, secondForm.draft);
      await anonymous.getByRole('button', { name: 'Submit', exact: true }).click();
      await anonymous.getByRole('heading', { name: 'Thank you!', exact: true }).waitFor();
      activePage = other;
      await other.goto(`${origin}/forms/${secondId}/responses`);
      await listed(other, '1 response');
      await openResponse(other);
      passed(`${size.name}: second owner's one-question form collects and displays its own anonymous response`);
      const secondQuestionId = (secondForm.draft.blocks || [secondForm.draft.question])[0].id;
      const secondPublicPath = `/api/public/forms/${secondId}`;
      const { revision } = (await api(anonymous, secondPublicPath)).data;
      for (let index = 0; index < 20; index++) assert.equal((await api(anonymous, secondPublicPath, 'POST', { revision, answers: { [secondQuestionId]: `Synthetic pagination ${index}` } })).status, 201);
      activePage = other;
      await other.reload();
      await listed(other, '21 responses');
      await other.getByRole('button', { name: 'Next page', exact: true }).click();
      await other.getByText('21–21 of 21', { exact: true }).waitFor();
      await openResponse(other);
      await other.getByRole('button', { name: 'Previous page', exact: true }).click();
      await other.getByText('1–20 of 21', { exact: true }).waitFor();
      passed(`${size.name}: actual Next/Previous pagination across 21 persisted responses`);
      activePage = owner;
      const types = ['Long text', 'Email', 'Number', 'Date', 'Single choice', 'Multiple choice', 'Dropdown', 'Rating', 'Consent', 'Heading', 'Description'];
      for (const type of types) {
        await owner.getByRole('button', { name: 'Add question', exact: true }).click();
        await owner.getByRole('dialog', { name: 'Add a question', exact: true }).getByRole('button', { name: type, exact: true }).click();
        const card = owner.locator('.fold-question.is-selected');
        await card.getByLabel(type === 'Heading' || type === 'Description' ? 'Content' : 'Question', { exact: true }).fill(`${type} question`);
        if (['Single choice', 'Multiple choice', 'Dropdown'].includes(type)) { await card.getByLabel('Option 1', { exact: true }).fill(`${type} first`); await card.getByLabel('Option 2', { exact: true }).fill(`${type} second`); }
      }
      await owner.getByLabel('Form description', { exact: true }).fill('Synthetic customer feedback. No real customer data.');
      await builderView(owner, 'Settings');
      await owner.getByRole('textbox', { name: 'Thank-you message', exact: true }).fill('Thanks, synthetic customer!');
      const logo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
      await owner.locator('.fold-form-settings input[type="file"]').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: logo });
      await owner.getByRole('button', { name: 'Change logo', exact: true }).waitFor();
      await save(owner);
      await builderView(owner, 'Edit');
      let form = (await api(owner, `/api/forms/${formId}`)).data;
      assert.equal(form.draft.blocks.length, 12);
      assert.equal(form.draft.blocks[0].id, originalQuestionId);
      passed(`${size.name}: all 12 types added and saved through UI`);
      await shot(owner, `${size.name}-editor`);
      await owner.goto(`${origin}/forms/${formId}/responses`);
      await owner.getByRole('heading', { name: 'No responses yet', exact: true }).waitFor();
      assert.equal(await owner.getByRole('button', { name: 'Clear filters', exact: true }).count(), 0);
      passed(`${size.name}: genuinely never-submitted form shows No responses yet`);
      await shot(owner, `${size.name}-never-submitted`);
      await owner.goto(`${origin}/forms/${formId}`);
      await owner.getByLabel('Form title', { exact: true }).waitFor();
      await owner.locator('.fold-question-row').nth(5).click();
      const choiceCard = owner.locator('.fold-question-settings');
      await choiceCard.getByLabel('Option 1', { exact: true }).fill('Only option');
      await choiceCard.getByLabel('Option 2', { exact: true }).fill('');
      const unfinishedCard = owner.locator('[data-block-id]').nth(5);
      await unfinishedCard.locator('.fold-issue').waitFor();
      await save(owner);
      await owner.getByRole('button', { name: '1 thing to finish', exact: true }).waitFor();
      await builderView(owner, 'Preview');
      await owner.getByRole('region', { name: 'Draft preview', exact: true }).getByText('Shows your last complete version.', { exact: true }).waitFor();
      await builderView(owner, 'Edit');
      await owner.reload(); await unfinishedCard.locator('.fold-issue').waitFor();
      await owner.locator('.fold-question-row').nth(5).click();
      assert.equal(await choiceCard.getByLabel('Option 1', { exact: true }).inputValue(), 'Only option');
      for (const [index, option] of form.draft.blocks[5].options.entries()) await choiceCard.getByLabel(`Option ${index + 1}`, { exact: true }).fill(option);
      await save(owner);
      assert.deepEqual((await api(owner, `/api/forms/${formId}`)).data.draft, form.draft);
      passed(`${size.name}: an unfinished choice is saved, marked at its question and never empties the preview`);
      for (const mode of ['Desktop', 'Phone']) {
        activePage = owner;
        await owner.getByLabel('Form title', { exact: true }).fill(`Draft preview ${size.name} ${mode}`);
        await builderView(owner, 'Preview');
        await owner.getByRole('button', { name: mode, exact: true }).click();
        const previewRegion = owner.getByRole('region', { name: 'Draft preview', exact: true });
        await previewRegion.getByRole('heading', { name: `Draft preview ${size.name} ${mode}`, exact: true }).waitFor();
        for (const device of ['Desktop', 'Phone']) assert.equal(await previewRegion.getByRole('button', { name: device, exact: true }).isVisible(), true);
        await answerFields(owner, form.draft, 'preview-');
        for (const name of ['Share', 'Publish', ...size.name === 'desktop' ? ['Desktop', 'Phone'] : []]) {
          const bounds = await owner.getByRole('button', { name, exact: true }).boundingBox();
          assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= size.width && bounds.y + bounds.height <= size.height, `${size.name}: ${name} remains in the scrolled viewport`);
        }
        await builderView(owner, 'Edit');
        assert.equal(await owner.getByLabel('Form title', { exact: true }).inputValue(), `Draft preview ${size.name} ${mode}`);
        await save(owner);
        assert.equal((await api(owner, `/api/public/forms/${formId}`)).status, 404, 'Autosaving preview edits must not publish a form');
        await builderView(owner, 'Preview');
        assert.equal(await owner.locator(`[id="preview-${originalQuestionId}"]`).inputValue(), '=Synthetic, "customer"');
        await owner.getByRole('button', { name: 'Test submission', exact: true }).click();
        await previewRegion.getByRole('status').getByText('Preview only — no response was stored.', { exact: true }).waitFor();
        await previewRegion.getByRole('status').getByText('Thanks, synthetic customer!', { exact: true }).waitFor();
        assert.deepEqual(previewPosts, []);
        assert.equal((await api(owner, `/api/forms/${formId}/responses?page=1`)).data.total, 0);
        assert.deepEqual((await api(owner, `/api/forms/${formId}`)).data.draft, { ...form.draft, title: `Draft preview ${size.name} ${mode}` });
        passed(`${size.name}: ${mode} autosaved preview preserves draft/answers, validates with zero public POSTs and unchanged response count`);
        await shot(owner, `${size.name}-preview-${mode.toLowerCase()}`);
        await builderView(owner, 'Edit');
        await owner.getByLabel('Form title', { exact: true }).fill(form.draft.title);
        await save(owner);
        await owner.reload(); await owner.getByLabel('Form title', { exact: true }).waitFor();
      }
      await publish(owner);
      assert.ok((await owner.getByLabel('Show it inside a web page', { exact: true }).inputValue()).includes(`/f/${formId}`));
      passed(`${size.name}: published link and embed code`);
      activePage = anonymous;
      await anonymous.goto(`${origin}/f/${formId}`);
      await anonymous.getByRole('button', { name: 'Submit', exact: true }).waitFor();
      await anonymous.getByRole('img', { name: 'Form logo', exact: true }).waitFor();
      await anonymous.getByRole('button', { name: 'Submit', exact: true }).click();
      assert.equal(await anonymous.locator(`[id="${originalQuestionId}"]`).evaluate(element => element.validity.valueMissing), true);
      await answerFields(anonymous, form.draft);
      await shot(anonymous, `${size.name}-public-filled`);
      await anonymous.getByRole('button', { name: 'Submit', exact: true }).click();
      await anonymous.getByText('Thanks, synthetic customer!', { exact: true }).waitFor();
      passed(`${size.name}: anonymous submission for every field, customized confirmation`);
      await shot(anonymous, `${size.name}-public-confirmation`);
      activePage = owner;
      await owner.goto(`${origin}/forms/${formId}/responses`);
      await listed(owner, '1 response');
      await openResponse(owner, `${size.name}-response-detail`);
      const original = (await api(owner, `/api/forms/${formId}/responses?page=1`)).data.records[0];
      await owner.getByLabel('Search answers', { exact: true }).fill('Fictional detailed');
      await listed(owner, '1 of 1 response');
      const nextMonth = new Date();
      nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1, 1);
      await choose(owner, 'Time', 'Choose dates');
      await chooseDate(owner, 'From', nextMonth.toISOString().slice(0, 10), true);
      await owner.getByText('No matching responses', { exact: true }).waitFor();
      await shot(owner, `${size.name}-filtered-empty`);
      await owner.getByRole('button', { name: 'Clear filters', exact: true }).click();
      assert.equal(await owner.getByLabel('Search answers', { exact: true }).inputValue(), '');
      await owner.getByRole('button', { name: /^From: / }).waitFor({ state: 'hidden' });
      await listed(owner, '1 response');
      const downloadPromise = owner.waitForEvent('download');
      await owner.getByRole('button', { name: 'Export CSV', exact: true }).click();
      await owner.getByRole('dialog', { name: 'Export responses', exact: true }).getByRole('button', { name: 'Export 1', exact: true }).click();
      const download = await downloadPromise;
      const csvPath = path.join(output, `${size.name}-responses.csv`);
      await download.saveAs(csvPath);
      assert.ok(fs.readFileSync(csvPath, 'utf8').includes("'=Synthetic"));
      assert.ok(fs.readFileSync(csvPath, 'utf8').split('\r\n')[0].includes('"Your name"'));
      passed(`${size.name}: search, date filters and spreadsheet-safe CSV download`);
      if (size.name === 'desktop') {
        const fixtureForm = await api(owner, '/api/forms', 'POST', {});
        assert.equal(fixtureForm.status, 201);
        const fixtureId = fixtureForm.data.id;
        const fixtureDb = new Client({ connectionString: process.env.DATABASE_URL });
        await fixtureDb.connect();
        const blocks = Array.from({length: 12}, (_, index) => ({
          id: randomUUID(), type: 'long_text', label: `Broad export field ${index}`, required: false,
        }));
        const schema = {title: 'Synthetic export', blocks};
        const selectedAnswers = Object.fromEntries(blocks.map(({id}) => [id, 'Batch export selection ' + 'x'.repeat(8_000)]));
        const today = new Date().toISOString().slice(0, 10);
        let expected;
        try {
          const { rows } = await fixtureDb.query(`
            INSERT INTO responses (form_id, schema_snapshot, answers, created_at)
            SELECT $1, $2::jsonb, $3::jsonb, $4::date + interval '12 hours'
            FROM generate_series(1,110) RETURNING id
          `, [fixtureId, JSON.stringify(schema), JSON.stringify(selectedAnswers), today]);
          expected = rows.map(({id}) => id).sort();
          await fixtureDb.query(`
            INSERT INTO responses (form_id, schema_snapshot, answers, created_at)
            VALUES ($1, $2::jsonb, $3::jsonb, $5::date - interval '12 hours'),
                   ($1, $2::jsonb, $4::jsonb, $5::date + interval '12 hours')
          `, [fixtureId, JSON.stringify(schema), JSON.stringify(selectedAnswers),
            JSON.stringify({[blocks[0].id]:'Outside the selection'}), today]);
        } finally {
          await fixtureDb.end();
        }
        await owner.goto(`${origin}/forms/${fixtureId}/responses`);
        await owner.getByLabel('Search answers', {exact: true}).fill('Batch export selection');
        await choose(owner, 'Time', 'Choose dates');
        await chooseDate(owner, 'From', today);
        await chooseDate(owner, 'To', today);
        await listed(owner, '110 of 112 responses');
        await owner.getByRole('button', {name: 'Export CSV', exact: true}).click();
        const [file] = await Promise.all([
          owner.waitForEvent('download'),
          owner.getByRole('dialog', {name: 'Export responses', exact: true}).getByRole('button', {name: 'Export 110', exact: true}).click(),
        ]);
        assert.equal(file.suggestedFilename(), 'Untitled form responses.csv');
        const whole = fs.readFileSync(await file.path(), 'utf8');
        assert.equal(whole.split('"Broad export field 0"').length, 2, 'The joined file has one line of headings');
        const exported = Array.from(whole.matchAll(/,"([0-9a-f-]{36})"\r$/gm), match => match[1]);
        assert.deepEqual(exported.sort(), expected);
        passed('desktop: a large filtered response set arrives as one file with one line of headings');
      }
      for (const [page, foreignId] of [[owner, secondId], [other, formId]]) {
        activePage = page;
        assert.equal((await api(page, `/api/forms/${foreignId}`)).status, 404);
        assert.equal((await api(page, `/api/forms/${foreignId}/export`)).status, 404);
        expectedNotFoundUrls.add(`${origin}/forms/${foreignId}`);
        await page.goto(`${origin}/forms/${foreignId}`);
        await page.getByRole('heading', { name: 'This page doesn’t exist', exact: true }).waitFor();
      }
      passed(`${size.name}: bidirectional owner page/API isolation`);
      activePage = owner;
      await owner.goto(`${origin}/forms/${formId}`); await owner.getByLabel('Form title', { exact: true }).waitFor();
      await owner.locator('#question').fill('Changed name label');
      await owner.getByRole('button', { name: 'Move question 1 down', exact: true }).click();
      await owner.getByRole('button', { name: 'Delete question 2', exact: true }).click();
      await save(owner);
      assert.equal((await api(anonymous, `/api/public/forms/${formId}`)).data.blocks[0].label, 'Your name');
      await publish(owner);
      assert.equal((await api(anonymous, `/api/public/forms/${formId}`)).data.blocks[0].type, 'long_text');
      assert.deepEqual((await api(owner, `/api/forms/${formId}/responses/${original.id}`)).data, original);
      passed(`${size.name}: reorder/delete/republish preserves original labels and answers`);
      await owner.goto(origin); await owner.getByRole('heading', { name: 'Active forms', exact: true }).waitFor();
      const name = `Synthetic all-fields ${size.name}`, renamed = `Renamed synthetic ${size.name}`, inList = title => owner.getByRole('link', { name: title, exact: true });
      await owner.getByRole('link', { name: `1 response to ${name}`, exact: true }).waitFor();
      await rowAction(owner, name, 'Rename');
      const renaming = owner.getByRole('dialog');
      await renaming.getByRole('textbox').fill(renamed);
      await renaming.getByRole('textbox').press('Enter');
      await renaming.waitFor({ state: 'hidden' });
      // The keyboard goes on where it was: at the row's menu button.
      await owner.waitForFunction(() => document.activeElement?.getAttribute('aria-label')?.startsWith('More actions for'));
      await inList(renamed).waitFor();
      await rowAction(owner, renamed, 'Duplicate');
      await inList(`${renamed} (copy)`).waitFor();
      const forms = (await api(owner, '/api/forms')).data;
      const copy = forms.records.find(item => item.title === `Renamed synthetic ${size.name} (copy)`);
      assert.equal(copy.responseCount, 0); assert.equal(copy.isPublished, false);
      passed(`${size.name}: dashboard rename, duplicate and real response counts`);
      await shot(owner, `${size.name}-dashboard`);
      await rowAction(owner, renamed, 'Archive');
      const closing = owner.getByRole('alertdialog');
      await closing.getByText('This form is live.', { exact: false }).waitFor();
      assert.equal((await api(anonymous, `/api/public/forms/${formId}`)).status, 200, 'A live link stays open until the owner agrees');
      await closing.getByRole('button', { name: 'Archive', exact: true }).click();
      await closing.waitFor({ state: 'hidden' });
      await inList(renamed).waitFor({ state: 'hidden' });
      assert.equal((await api(anonymous, `/api/public/forms/${formId}`, 'POST', { answers: {} })).status, 404);
      activePage = owner;
      await owner.goto(`${origin}/archived`);
      await inList(renamed).waitFor();
      await shot(owner, `${size.name}-archived`);
      await rowAction(owner, renamed, 'Restore');
      await owner.getByText('Restored as a draft.', { exact: false }).waitFor();
      await owner.goto(origin);
      await inList(renamed).waitFor();
      assert.equal((await api(anonymous, `/api/public/forms/${formId}`)).status, 404);
      assert.deepEqual((await api(owner, `/api/forms/${formId}/responses/${original.id}`)).data, original);
      passed(`${size.name}: archive blocks direct submissions, restore keeps history and stays private`);
      await owner.goto(`${origin}/forms/${formId}`); await owner.getByLabel('Form title', { exact: true }).waitFor(); await publish(owner);
      const embed = await contexts[2].newPage();
      activePage = embed;
      await contexts[2].grantPermissions(['local-network-access'], { origin: 'http://127.0.0.1:3999' });
      await embed.route('http://127.0.0.1:3999/**', route => route.fulfill({ contentType: 'text/html', body: `<html><body style="margin:0"><iframe title="Embedded Fold" src="${origin}/f/${formId}" style="border:0;width:100%;height:900px"></iframe></body></html>` }));
      await embed.goto('http://127.0.0.1:3999/');
      await embed.frameLocator('iframe').getByRole('button', { name: 'Submit', exact: true }).waitFor();
      const latest = (await api(owner, `/api/forms/${formId}`)).data.draft;
      await answerFields(embed.frameLocator('iframe'), latest);
      await shot(embed, `${size.name}-iframe`);
      await embed.frameLocator('iframe').getByRole('button', { name: 'Submit', exact: true }).click();
      await embed.frameLocator('iframe').getByText('Thanks, synthetic customer!', { exact: true }).waitFor();
      assert.equal((await api(owner, `/api/forms/${formId}/responses?page=1`)).data.total, 2);
      await embed.close();
      activePage = owner;
      passed(`${size.name}: real cross-origin iframe renders and stores anonymous submission`);
      await owner.getByRole('button', { name: 'Unpublish form', exact: true }).click();
      await owner.getByRole('alertdialog').getByRole('button', { name: 'Unpublish', exact: true }).click();
      await owner.getByText('The form is closed.', { exact: false }).waitFor();
      assert.equal((await api(anonymous, `/api/public/forms/${formId}`, 'POST', { answers: {} })).status, 404);
      passed(`${size.name}: unpublish rejects direct anonymous submissions`);
      for (const page of [owner, other]) {
        activePage = page;
        await page.goto(origin);
        await page.getByRole('heading', { name: 'Active forms', exact: true }).waitFor();
        if (size.name === 'mobile') await page.getByRole('button', { name: 'Open menu', exact: true }).click();
        await page.getByRole('button', { name: /^User menu for/ }).locator('visible=true').click();
        await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
        await page.getByRole('heading', { name: 'Welcome back', exact: true }).waitFor();
      }
      for (const context of contexts) await context.close();
    }
    assert.deepEqual(report.errors, []);
    assert.deepEqual(report.failedRequests, []);
    report.status = report.frameworkErrors.length ? 'passed_with_caveats' : 'passed';
  } catch (error) {
    report.status = 'failed'; report.failures.push({ message: error.message, stack: error.stack, url: activePage?.url() });
    console.error(error.stack); if (activePage && !activePage.isClosed()) await shot(activePage, 'failure').catch(() => {});
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    const db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    try { const deleted = await db.query('DELETE FROM "user" WHERE email=ANY($1::text[]) RETURNING id', [owners.map(owner => owner.email)]); report.cleanup = { fixtureOwners: deleted.rowCount }; }
    finally { await db.end(); }
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
    console.log(`BUILDER_BROWSER_${report.status?.toUpperCase()} ${report.checks.length} checks; report=${path.join(output, 'report.json')}`);
  }
})();
