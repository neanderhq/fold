// Editor regressions against the real app and a disposable PostgreSQL workspace.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const { Client } = require('pg');
const { chromium } = require('playwright');
const origin = process.env.FOLD_APP_URL;
const database = process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL;
assert.equal(process.env.DATABASE_URL, database);
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(database).hostname));
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname));
const marker = randomUUID(), email = `editor-${marker}@example.invalid`, password = `Editor!${marker}`;
const output = `.cache/editor-gate/${marker}`; fs.mkdirSync(output, { recursive: true });
const checks = [];
const passed = name => { checks.push(name); console.log(`PASS ${name}`); };
async function saved(page) { await page.getByRole('status', { name: 'Draft save status', exact: true }).getByText('All changes saved', { exact: true }).waitFor(); }
async function json(response, status = 200) { assert.equal(response.status(), status, await response.text()); return response.json(); }
let browser;
(async () => {
  try {
    browser = await chromium.launch();
    const context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const ip = `2001:db8:${marker.slice(0, 4)}:${marker.slice(4, 8)}::1`;
    await json(await context.request.post('/api/auth/sign-up/email', { headers: { origin, 'x-forwarded-for': ip }, data: { name: 'Fictional editor owner', email, password } }));
    await page.goto('/'); await page.getByRole('heading', { name: 'Active forms', exact: true }).waitFor();
    await page.getByRole('button', { name: 'New form', exact: true }).first().click();
    await page.getByRole('button', { name: /^Blank form/ }).click();
    await page.getByLabel('Form title', { exact: true }).waitFor();
    const id = new URL(page.url()).pathname.split('/')[2], path = `/api/forms/${id}`;
    const read = async () => json(await context.request.get(path));
    await page.getByLabel('Form title', { exact: true }).fill('A draft saved automatically');
    await saved(page); assert.equal((await read()).draft.title, 'A draft saved automatically');
    await page.reload(); assert.equal(await page.getByLabel('Form title', { exact: true }).inputValue(), 'A draft saved automatically');
    passed('Draft autosaves and survives a reload without pressing Save');

    await page.getByLabel('Form title', { exact: true }).fill('Keep my space ');
    await saved(page); assert.equal(await page.getByLabel('Form title', { exact: true }).inputValue(), 'Keep my space ');
    await page.getByLabel('Form title', { exact: true }).press('End');
    await page.getByLabel('Form title', { exact: true }).pressSequentially('while typing');
    await saved(page); assert.equal((await read()).draft.title, 'Keep my space while typing');
    passed('Saving canonical text preserves the space before the next word');

    // Hold one successful API receipt at a deterministic UI boundary, without
    // simulating a transport fault, to exercise typing during a pending save.
    let release, received;
    const receipt = new Promise(resolve => { received = resolve; });
    const barrier = new Promise(resolve => { release = resolve; });
    await page.route(`**${path}`, async route => {
      if (route.request().method() !== 'PATCH') return route.continue();
      const response = await route.fetch(); received(); await barrier; await route.fulfill({ response });
    }, { times: 1 });
    await page.getByLabel('Form title', { exact: true }).fill('First pending save');
    await receipt;
    await page.getByLabel('Form title', { exact: true }).fill('Latest typing wins');
    release(); await saved(page);
    assert.equal(await page.getByLabel('Form title', { exact: true }).inputValue(), 'Latest typing wins');
    assert.equal((await read()).draft.title, 'Latest typing wins');
    passed('Typing during a save is retained and saved next');

    // HTTP application-status fixture; no network outage or fake transport fault.
    await page.route(`**${path}`, route => route.fulfill({ status: 503, json: { error: 'Fixture save unavailable' } }), { times: 1 });
    await page.getByLabel('Form title', { exact: true }).fill('Retained after save error');
    await page.getByText('Not saved', { exact: true }).waitFor();
    assert.equal(await page.getByLabel('Form title', { exact: true }).inputValue(), 'Retained after save error');
    await page.getByRole('link', { name: 'Responses', exact: true }).first().click();
    await page.getByRole('heading', { name: 'Responses', exact: true }).waitFor();
    await page.getByRole('link', { name: 'Edit', exact: true }).first().click();
    assert.equal(await page.getByLabel('Form title', { exact: true }).inputValue(), 'Retained after save error');
    await saved(page); assert.equal((await read()).draft.title, 'Retained after save error');
    passed('Failed save stays visible, keeps the edits on every tab and saves on its own');

    const original = (await read()).draft.question.id;
    await page.getByRole('button', { name: 'Add question', exact: true }).click();
    const picker = page.getByRole('dialog', { name: 'Add a question', exact: true });
    await picker.getByRole('button', { name: 'Email', exact: true }).click();
    await page.locator('.fold-question.is-selected').getByLabel('Question', { exact: true }).fill('Contact email');
    await page.getByRole('button', { name: 'Duplicate question 2', exact: true }).click();
    await saved(page);
    let form = await read();
    assert.equal(form.draft.blocks.length, 3); assert.equal(form.draft.blocks[0].id, original);
    const duplicate = form.draft.blocks[2]; assert.notEqual(duplicate.id, form.draft.blocks[1].id);
    assert.deepEqual({ ...duplicate, id: form.draft.blocks[1].id }, form.draft.blocks[1]);
    await page.getByRole('button', { name: 'Move question 3 up', exact: true }).click(); await saved(page);
    assert.equal((await read()).draft.blocks[1].id, duplicate.id);
    // The whole question follows the cursor from where it was taken, and Escape puts it back.
    const cards = page.locator('.fold-question:not(.fold-drag-picture)'), carried = page.locator('.fold-drag-picture');
    const take = async () => {
      const grip = await page.getByRole('button', { name: 'Drag question 2 to another place', exact: true }).boundingBox(), card = await cards.nth(1).boundingBox();
      const x = grip.x + grip.width / 2, y = grip.y + grip.height / 2;
      await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 6, y + 8);
      const box = await carried.boundingBox();
      assert.ok(Math.abs(box.x - card.x - 6) < 1 && Math.abs(box.y - card.y - 8) < 1 && Math.abs(box.width - card.width) < 1);
      const first = await cards.first().boundingBox(); await page.mouse.move(x, first.y + 4, { steps: 5 });
      await page.locator('.fold-drop-line').waitFor();
    };
    await take(); await page.keyboard.press('Escape'); await carried.waitFor({ state: 'detached' }); await page.mouse.up();
    assert.equal(await cards.nth(1).getAttribute('data-block-id'), duplicate.id);
    await take(); await page.mouse.up(); await carried.waitFor({ state: 'detached' });
    await saved(page); assert.equal((await read()).draft.blocks[0].id, duplicate.id);
    await page.getByText('Question moved to place 1', { exact: true }).waitFor(); await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await saved(page); assert.equal((await read()).draft.blocks[1].id, duplicate.id);
    passed('Picker, question duplication, keyboard-accessible move controls and real dragging preserve IDs');

    await page.getByRole('group', { name: 'Builder view', exact: true }).getByRole('link', { name: 'Settings', exact: true }).click();
    // Settings open beside the preview, which shows every change at once and keeps the test answers.
    await page.waitForURL(`**/forms/${id}/settings`); const draftPreview = page.getByRole('region', { name: 'Draft preview', exact: true });
    await page.getByRole('textbox', { name: 'Thank-you message', exact: true }).fill('Thanks for your fictional response!');
    await draftPreview.getByText('Thanks for your fictional response!', { exact: true }).waitFor();
    await draftPreview.getByRole('button', { name: 'Form', exact: true }).click(); await page.getByRole('radio', { name: /^Meadow/ }).check({ force: true });
    assert.equal(await page.locator('.fold-preview-sheet').getAttribute('data-form-appearance'), 'meadow');
    const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    // What is typed while the picture is on its way stays.
    await page.route('**/logo', async route => { await new Promise(done => setTimeout(done, 600)); await route.continue(); });
    await page.locator('.fold-form-settings input[type="file"]').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: picture });
    await page.getByRole('textbox', { name: 'Thank-you message', exact: true }).fill('Thanks, typed meanwhile!');
    const logo = await draftPreview.getByAltText('Form logo').getAttribute('src'); assert.equal((await context.request.get(logo)).headers()['content-type'], 'image/png');
    await page.getByRole('button', { name: 'Change logo', exact: true }).waitFor(); await page.unroute('**/logo'); await saved(page);
    assert.equal((await read()).draft.confirmation, 'Thanks, typed meanwhile!'); await page.reload(); await draftPreview.getByAltText('Form logo').waitFor();
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    const sharing = page.getByRole('dialog', { name: 'Share your form', exact: true }); await sharing.waitFor();
    assert.ok((await sharing.getByLabel('Public link', { exact: true }).inputValue()).endsWith(`/f/${id}`));
    await sharing.getByRole('button', { name: 'Close', exact: true }).click();
    const published = await json(await context.request.get(`/api/public/forms/${id}`));
    await page.getByRole('link', { name: 'Edit', exact: true }).first().click();
    await page.getByLabel('Form title', { exact: true }).fill('Draft changes stay private'); await saved(page);
    await page.getByText('Unpublished changes', { exact: true }).waitFor();
    assert.deepEqual(await json(await context.request.get(`/api/public/forms/${id}`)), published);
    await page.getByRole('button', { name: 'Publish changes', exact: true }).click();
    await page.getByText('Your changes are live.', { exact: true }).waitFor(); assert.equal((await json(await context.request.get(`/api/public/forms/${id}`))).title, 'Draft changes stay private');
    passed('Publishing opens sharing; autosaved edits stay private until explicit republication');

    const liveBeforeReview = await json(await context.request.get(`/api/public/forms/${id}`));
    await page.getByRole('button', { name: 'Add question', exact: true }).click();
    await picker.getByRole('button', { name: 'Long text', exact: true }).click();
    await page.locator('.fold-question.is-selected').getByLabel('Question', { exact: true }).fill('Meal preferences');
    await saved(page);
    const republish = page.getByRole('button', { name: 'Publish changes', exact: true });
    const review = page.getByRole('alertdialog', { name: 'Review newly required questions', exact: true });
    await republish.click();
    await review.getByText('Meal preferences', { exact: true }).waitFor();
    assert.equal(await review.getByRole('listitem').count(), 1);
    assert.deepEqual(await json(await context.request.get(`/api/public/forms/${id}`)), liveBeforeReview);
    await review.getByRole('button', { name: 'Back to editing', exact: true }).click();
    await review.waitFor({ state: 'hidden' });
    assert.deepEqual(await json(await context.request.get(`/api/public/forms/${id}`)), liveBeforeReview);
    await republish.click();
    await review.getByRole('button', { name: 'Publish changes', exact: true }).click();
    await review.waitFor({ state: 'hidden' });
    await page.getByText('Published', { exact: true }).waitFor();
    const liveAfterReview = await json(await context.request.get(`/api/public/forms/${id}`));
    assert.equal(liveAfterReview.blocks.find(block => block.label === 'Meal preferences').required, true);
    passed('Publishing again lists only newly required questions and keeps the live form unchanged until confirmation');

    for (const width of [1440, 900, 375]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.screenshot({ path: `${output}/editor-${width}.png`, fullPage: true, animations: 'disabled' });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      for (const name of ['Share', 'Publish changes']) assert.ok(await page.getByRole('button', { name, exact: true }).isVisible());
      await page.getByRole('button', { name: 'Share', exact: true }).click();
      await sharing.waitFor(); await page.screenshot({ path: `${output}/share-${width}.png`, animations: 'disabled' });
      await sharing.getByRole('button', { name: 'Close', exact: true }).click();
    }
    passed('Desktop, tablet and mobile editor/share layouts have no horizontal overflow');
    assert.deepEqual(errors, []); await context.close();
    fs.writeFileSync(`${output}/report.json`, JSON.stringify({ status: 'passed', checks }, null, 2));
    console.log(`EDITOR_BROWSER_PASSED ${checks.length} checks; report=${output}/report.json`);
  } finally {
    await browser?.close(); const db = new Client({ connectionString: database }); await db.connect();
    try { await db.query('DELETE FROM "user" WHERE email=$1', [email]); } finally { await db.end(); }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
