// Nothing typed is lost: unfinished questions, Back, reload, a lost connection, two windows, an ended session and a form that changes while it is answered.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');
const { chromium } = require('playwright');

const origin = process.env.FOLD_APP_URL, database = process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL;
assert.equal(process.env.DATABASE_URL, database);
for (const value of [origin, database]) assert.ok(['127.0.0.1', 'localhost'].includes(new URL(value).hostname));
const run = randomUUID(), email = `kept-${run}@example.invalid`, password = `Fold!${run}`;
const passed = name => console.log(`PASS ${name}`);
async function json(response, status = 200) { assert.equal(response.status(), status, await response.text()); return response.json(); }

(async () => {
  const db = new Client({ connectionString: database }); await db.connect();
  const browser = await chromium.launch();
  try {
    const owner = await browser.newContext({ baseURL: origin, locale: 'en-US', timezoneId: 'America/New_York', viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'x-forwarded-for': `2001:db8:${run.slice(0, 4)}::1` } });
    await json(await owner.request.post('/api/auth/sign-up/email', { headers: { origin }, data: { name: 'Fictional owner', email, password } }));
    const form = await json(await owner.request.post('/api/forms', { headers: { origin }, data: { starter: 'feedback' } }), 201), path = `/api/forms/${form.id}`;
    const read = async () => json(await owner.request.get(path));
    const page = await owner.newPage(), errors = []; page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message));
    const question = page.locator('[data-block-id] textarea.fold-inline-question'), intro = page.locator('#form-description');
    const saved = tab => tab.locator('[data-save-state="saved"]').waitFor();
    await page.goto('/'); await page.getByRole('link', { name: 'Customer feedback', exact: true }).click(); await intro.waitFor();
    await question.nth(0).fill(''); await intro.fill('Typed after an empty question'); await saved(page);
    assert.equal((await read()).unfinished.description, 'Typed after an empty question');
    await question.nth(2).click(); await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await page.waitForFunction(id => document.activeElement?.closest('[data-block-id]')?.dataset.blockId === id, form.draft.blocks[0].id);
    assert.equal((await read()).isPublished, false);
    passed('An empty question stops nothing else from being saved, and Publish leads to it');

    await question.nth(0).fill('Your fictional name'); await page.goBack(); await page.getByRole('heading', { name: 'Active forms' }).waitFor();
    for (let i = 0; i < 40 && (await read()).unfinished; i++) await page.waitForTimeout(100);
    assert.equal((await read()).draft.blocks[0].label, 'Your fictional name');
    passed('Back right after typing keeps the text');

    await page.goForward(); await intro.waitFor();
    await page.route(`**${path}`, route => route.request().method() === 'PATCH' ? route.abort() : route.continue());
    await intro.fill('Typed without a connection'); await page.locator('[data-save-state="error"]').waitFor(); await page.reload(); await intro.waitFor();
    assert.equal(await intro.inputValue(), 'Typed without a connection');
    await page.unroute(`**${path}`); await page.evaluate(() => window.dispatchEvent(new Event('online'))); await saved(page); assert.equal((await read()).draft.description, 'Typed without a connection');
    passed('A lost connection and a reload keep the text, and it is saved when the connection is back');

    const other = await owner.newPage(); other.setDefaultTimeout(15000); await other.goto(`/forms/${form.id}`); await other.locator('#form-description').waitFor();
    await other.locator('#title').fill('Second window'); await saved(other); await intro.fill('First window');
    const choice = page.getByRole('alertdialog'); await choice.waitFor(); assert.equal((await read()).draft.title, 'Second window'); assert.equal((await read()).draft.description, 'Typed without a connection');
    await choice.getByRole('button', { name: 'Use the saved version' }).click(); await saved(page); assert.equal(await page.locator('#title').inputValue(), 'Second window'); await other.close();
    passed('A second window is never overwritten without asking');

    await page.getByRole('button', { name: 'Settings for question 2', exact: true }).click(); await page.getByRole('button', { name: 'Delete question 2', exact: true }).click();
    const kept = form.draft.blocks[1].id; assert.equal(await page.locator(`[data-block-id="${kept}"]`).count(), 0);
    await page.getByRole('button', { name: 'Undo', exact: true }).click(); assert.equal(await page.locator('[data-block-id]').nth(1).getAttribute('data-block-id'), kept);
    passed('A deleted question can be brought back');

    await owner.clearCookies(); await intro.fill('Typed after the session ended');
    const again = page.getByRole('dialog', { name: 'Sign in again' }); await again.getByLabel('Password', { exact: true }).fill(password); await again.getByRole('button', { name: 'Sign in' }).click();
    await saved(page); assert.equal((await read()).draft.description, 'Typed after the session ended');
    passed('Signing in again happens over the page and saves the text');

    await page.getByRole('button', { name: 'Publish', exact: true }).click(); await page.getByRole('dialog', { name: 'Share your form' }).waitFor(); await page.keyboard.press('Escape');
    const visitor = await browser.newContext({ baseURL: origin, viewport: { width: 375, height: 812 } }), answer = await visitor.newPage(); answer.setDefaultTimeout(15000);
    const name = answer.getByLabel(/Your fictional name/);
    await answer.goto(`/f/${form.id}`); await name.fill('Priya Shah'); await answer.reload(); await name.waitFor(); assert.equal(await name.inputValue(), 'Priya Shah');
    await answer.getByRole('radio', { name: '4', exact: true }).click();
    const star = await answer.getByRole('radio', { name: '4', exact: true }).evaluate(element => getComputedStyle(element).backgroundColor); assert.equal(star, 'rgba(0, 0, 0, 0)', 'The chosen star stays a star');
    await intro.fill('Changed while someone answers'); await page.getByRole('button', { name: 'Publish changes' }).click(); await page.getByText('Your changes are live.').waitFor();
    for (const field of await answer.getByRole('textbox').all()) if (!await field.inputValue()) await field.fill('Everything was clear');
    const boxes = answer.getByRole('checkbox'); if (await boxes.count()) await boxes.first().check();
    await answer.getByRole('button', { name: 'Submit', exact: true }).click(); await answer.getByText('This form was just updated.').waitFor(); assert.equal(await name.inputValue(), 'Priya Shah');
    await answer.getByRole('button', { name: 'Submit', exact: true }).click(); await answer.getByRole('heading', { name: 'Thank you!' }).waitFor();
    await answer.reload(); await name.waitFor(); assert.equal(await name.inputValue(), '');
    assert.equal((await json(await owner.request.get(`${path}/responses?page=1`))).total, 1);
    passed('Someone answering keeps their answers over a reload and a newly published version');
    assert.deepEqual(errors, []);
    console.log('WORK_IS_KEPT_PASSED');
  } finally {
    await browser.close();
    try { await db.query('DELETE FROM "user" WHERE email=$1', [email]); } finally { await db.end(); }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
