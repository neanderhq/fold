// The responses table, its drawer and its filters, against the real app and fictional responses.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');
const { chromium } = require('playwright');

const origin = process.env.FOLD_APP_URL, database = process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL;
assert.equal(process.env.DATABASE_URL, database);
for (const value of [origin, database]) assert.ok(['127.0.0.1', 'localhost'].includes(new URL(value).hostname));
const run = randomUUID(), email = `responses-${run}@example.invalid`, password = `Fold!${run}`;
const passed = name => console.log(`PASS ${name}`);
async function json(response, status = 200) { assert.equal(response.status(), status, await response.text()); return response.json(); }

(async () => {
  const db = new Client({ connectionString: database }); await db.connect();
  const browser = await chromium.launch();
  try {
    const owner = await browser.newContext({ baseURL: origin, locale: 'en-US', timezoneId: 'America/New_York', viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'x-forwarded-for': `2001:db8:${run.slice(0, 4)}::1` } });
    await json(await owner.request.post('/api/auth/sign-up/email', { headers: { origin }, data: { name: 'Fictional owner', email, password } }));
    const form = await json(await owner.request.post('/api/forms', { headers: { origin }, data: {} }), 201), path = `/forms/${form.id}/responses`;
    const [who, stars, liked] = [randomUUID(), randomUUID(), randomUUID()];
    const schema = { title: 'Fictional feedback', blocks: [{ id: who, type: 'short_text', label: 'Your name', required: true }, { id: stars, type: 'rating', label: 'How was your experience?', required: true, max: 5 },
      { id: liked, type: 'multi_choice', label: 'What worked well?', required: false, options: ['Clarity', 'Speed'] }] };
    await json(await owner.request.patch(`/api/forms/${form.id}`, { headers: { origin }, data: schema }));
    await db.query(`INSERT INTO responses (form_id, schema_snapshot, answers, created_at)
      SELECT $1, $2::jsonb, jsonb_build_object($3::text, 'Person ' || n, $4::text, 1 + n % 5, $5::text, CASE WHEN n % 2 = 0 THEN '["Speed"]'::jsonb ELSE '[]'::jsonb END), '2026-12-19T12:00:00Z'::timestamptz - n * interval '1 hour'
      FROM generate_series(1, 45) n`, [form.id, JSON.stringify(schema), who, stars, liked]);
    await db.query('INSERT INTO responses (form_id, schema_snapshot, answers, created_at) VALUES ($1, $2, $3, $4)', [form.id, schema, { [who]: 'Late Evening', [stars]: 5 }, '2026-12-21T03:30:00Z']);

    const page = await owner.newPage(), errors = []; page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message));
    const drawer = page.locator('[data-drawer]'), title = drawer.getByRole('heading').first(), rows = page.locator('tbody tr');
    const count = text => page.getByRole('columnheader', { name: text, exact: true }).waitFor();
    await page.goto(path); await count('46 responses'); assert.equal(await rows.count(), 20);
    await page.getByRole('button', { name: 'Person 19', exact: true }).click();
    await title.filter({ hasText: 'Person 19' }).waitFor(); assert.match(page.url(), /response=/);
    await page.waitForFunction(() => { const box = document.querySelector('[data-drawer]').getBoundingClientRect(); return box.top >= 0 && box.left >= 0 && box.bottom <= innerHeight && box.right <= innerWidth; });
    await drawer.getByRole('button', { name: 'Next', exact: true }).click(); await title.filter({ hasText: 'Person 20' }).waitFor(); assert.match(page.url(), /page=2/);
    await drawer.getByRole('button', { name: 'Previous', exact: true }).click(); await title.filter({ hasText: 'Person 19' }).waitFor();
    await page.keyboard.press('Escape'); await drawer.waitFor({ state: 'hidden' });
    passed('A response opens in a drawer on the screen; Next and Previous go on over the pages');

    const search = page.getByLabel('Search answers', { exact: true });
    await search.fill('experience'); await page.getByText('No matching responses', { exact: true }).waitFor();
    await search.fill('person 4'); await count('7 of 46 responses'); await search.fill(''); await count('46 responses');
    await page.getByRole('button', { name: 'Filters' }).click(); await page.getByRole('button', { name: /What worked well/ }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Speed' }).click(); await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
    await count('22 of 46 responses'); await page.reload(); await count('22 of 46 responses');
    passed('Search reads the answers and not the questions; a filter survives a reload');

    await page.goto(`${path}?days=own&from=2026-12-20&to=2026-12-20`); await count('1 of 46 responses');
    await page.getByRole('button', { name: 'Late Evening', exact: true }).waitFor(); await page.getByText('Dec 20, 2026', { exact: true }).last().waitFor();
    passed('A day is the day of the person who reads it');

    await page.goto(`${path}?page=2`); await page.getByText('21–40 of 46', { exact: true }).waitFor(); await page.reload(); await page.getByText('21–40 of 46', { exact: true }).waitFor();
    for (const index of [0, 1]) await rows.nth(index).getByRole('checkbox').click();
    await page.getByRole('region', { name: 'Selected rows' }).getByRole('button', { name: 'Delete' }).click();
    const confirm = page.getByRole('alertdialog'); await confirm.getByRole('button', { name: 'Cancel' }).click(); await confirm.waitFor({ state: 'hidden' });
    assert.equal((await db.query('SELECT count(*)::int n FROM responses WHERE form_id=$1', [form.id])).rows[0].n, 46);
    await page.getByRole('region', { name: 'Selected rows' }).getByRole('button', { name: 'Delete' }).click(); await confirm.getByRole('button', { name: 'Delete' }).click(); await count('44 responses');
    assert.equal((await db.query('SELECT count(*)::int n FROM responses WHERE form_id=$1', [form.id])).rows[0].n, 44);
    passed('Deleting asks first and removes only the chosen responses');

    const { rows: [last] } = await db.query('SELECT id, answers FROM responses WHERE form_id=$1 ORDER BY created_at LIMIT 1', [form.id]);
    const visitor = await browser.newContext({ baseURL: origin }), link = await visitor.newPage();
    await link.goto(`${path}?response=${last.id}`); await link.getByLabel('Email address').fill(email); await link.locator('input#password').fill(password);
    await link.getByRole('button', { name: 'Sign in', exact: true }).click(); await link.locator('[data-drawer]').getByRole('heading', { name: last.answers[who] }).waitFor();
    passed('The link in an email opens its response after signing in');
    for (const width of [820, 375]) { await page.setViewportSize({ width, height: 812 }); await page.goto(path); await count('44 responses'); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `No sideways scrolling at ${width}`); }
    assert.deepEqual(errors, []);
    console.log('RESPONSE_NAVIGATION_PASSED');
  } finally {
    await browser.close();
    try { await db.query('DELETE FROM "user" WHERE email=$1', [email]); } finally { await db.end(); }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
