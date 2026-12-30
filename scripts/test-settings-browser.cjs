// The settings: each value is saved, used where it belongs, survives a reload and stays with its owner.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');
const { chromium } = require('playwright');

const origin = process.env.FOLD_APP_URL, database = process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL;
assert.equal(process.env.DATABASE_URL, database);
for (const value of [origin, database]) assert.ok(['127.0.0.1', 'localhost'].includes(new URL(value).hostname));
const run = randomUUID(), email = `settings-${run}@example.invalid`, otherEmail = `other-${run}@example.invalid`, password = `Fold!${run}`, changed = `New!${run}`;
const passed = name => console.log(`PASS ${name}`);
async function json(response, status = 200) { assert.equal(response.status(), status, await response.text()); return response.json(); }
// One small picture that is wider than high.
const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DwH4QZYAwAR8oH+Rq28akAAAAASUVORK5CYII=', 'base64');
const another = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQSHgAAAIEAWFYJMtfAAAAAElFTkSuQmCC', 'base64');

(async () => {
  const db = new Client({ connectionString: database }); await db.connect();
  const browser = await chromium.launch();
  const device = (n, more = {}) => browser.newContext({ baseURL: origin, locale: 'en-US', timezoneId: 'America/New_York', viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'x-forwarded-for': `2001:db8:${run.slice(0, 4)}::${n}` }, ...more });
  try {
    const owner = await device(1), second = await device(2), stranger = await device(3), out = await device(4), headers = { origin };
    await json(await owner.request.post('/api/auth/sign-up/email', { headers, data: { name: 'Fictional owner', email, password } }));
    await json(await second.request.post('/api/auth/sign-in/email', { headers, data: { email, password } }));
    await json(await stranger.request.post('/api/auth/sign-up/email', { headers, data: { name: 'Someone else', email: otherEmail, password } }));
    const form = await json(await owner.request.post('/api/forms', { headers, data: { starter: 'feedback' } }), 201);
    const page = await owner.newPage(), errors = []; page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message));
    const side = page.locator('#app-sidebar');
    // The picture is the button. Without one it opens the file chooser at once, with one a small menu.
    // Playwright stops catching file choosers while nothing listens, and can miss the next one on a slow machine.
    page.on('filechooser', () => {});
    const choose = async (press, buffer) => { const [chooser] = await Promise.all([page.waitForEvent('filechooser'), press()]); await chooser.setFiles(buffer ? { name: 'me.png', mimeType: 'image/png', buffer } : []); };
    const pictureMenu = async (what, action) => { await page.getByRole('button', { name: `Change ${what}` }).click(); await page.getByRole('menuitem', { name: action }).click(); };

    await page.goto('/'); await side.getByRole('link', { name: 'Settings', exact: true }).click();
    await page.waitForURL('**/settings/profile'); await page.getByRole('heading', { name: 'Profile' }).waitFor();
    await page.goto('/settings'); await page.waitForURL('**/settings/profile');
    await page.getByRole('button', { name: 'Edit name' }).click(); await page.getByRole('textbox', { name: 'Name' }).fill('Avery Lane');
    const nav = page.getByRole('navigation', { name: 'Settings' });
    await nav.getByRole('link', { name: 'Password' }).click(); await page.getByRole('alertdialog', { name: 'Leave without saving?' }).getByRole('button', { name: 'Stay' }).click();
    assert.equal(await page.getByRole('textbox', { name: 'Name' }).inputValue(), 'Avery Lane');
    await page.getByRole('button', { name: 'Save name' }).click(); await side.getByText('Avery Lane').first().waitFor();
    await page.reload(); await side.getByText('Avery Lane').first().waitFor();
    const add = page.getByRole('button', { name: 'Add picture' });
    await choose(() => add.click()); assert.equal(await side.locator('img[src*="/api/me/picture"]').count(), 0);
    await add.focus(); await choose(() => page.keyboard.press('Enter'), picture);
    const face = side.locator('img[src*="/api/me/picture"]'); await face.waitFor(); const photo = await face.getAttribute('src');
    assert.equal((await owner.request.get(photo)).headers()['content-type'], 'image/jpeg'); await json(await stranger.request.get(photo), 404); await json(await out.request.get(photo), 401);
    await page.getByText('Picture saved.', { exact: true }).waitFor({ state: 'attached' });
    const change = page.getByRole('button', { name: 'Change picture' }); await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Change picture');
    await page.keyboard.press('Enter'); await choose(() => page.getByRole('menuitem', { name: 'Choose another' }).press('Enter'), another);
    await page.waitForFunction(before => { const now = document.querySelector('#app-sidebar img[src*="/api/me/picture"]')?.getAttribute('src'); return now && now !== before; }, photo);
    await page.reload(); await face.waitFor(); await change.click(); await page.keyboard.press('Escape'); await page.getByRole('menu').waitFor({ state: 'detached' });
    await pictureMenu('picture', 'Remove picture'); await face.waitFor({ state: 'detached' }); await add.waitFor();
    passed('A picture is saved, private to the owner and removed again');
    passed('A name is changed in place, asked about before leaving, and shown in the side panel');

    await nav.getByRole('link', { name: 'General' }).click(); await page.waitForURL('**/settings/general');
    await page.getByRole('button', { name: 'Edit company name' }).click(); await page.getByRole('textbox', { name: 'Company name' }).fill('Harbor Workshop'); await page.keyboard.press('Enter');
    await side.getByText('Harbor Workshop').waitFor();
    const file = page.locator('input[type="file"]');
    await file.setInputFiles({ name: 'notes.png', mimeType: 'image/png', buffer: Buffer.from('not a picture') }); await page.getByText('This file couldn’t be opened as a picture.').waitFor();
    await file.setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: picture });
    const logo = side.locator('img[src*="/api/workspace/logo"]').first(); await logo.waitFor();
    await page.waitForFunction(() => document.querySelector('#app-sidebar img').naturalWidth > 0);
    const address = await logo.getAttribute('src');
    assert.equal((await owner.request.get(address)).headers()['content-type'], 'image/png');
    await json(await stranger.request.get(address), 404); await json(await out.request.get(address), 401);
    await page.reload(); await logo.waitFor();
    await pictureMenu('logo', 'Remove logo'); await logo.waitFor({ state: 'detached' });
    passed('The company name and logo are saved, shown, private to the owner and removed again');

    await page.getByRole('button', { name: /^Time zone/ }).click(); await page.getByRole('combobox', { name: 'Search time zones' }).fill('tokyo'); await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Time zone: Asia/Tokyo' }).waitFor(); await page.getByText('Time zone saved').waitFor();
    await db.query("UPDATE forms SET updated_at = '2026-12-10T20:00:00Z' WHERE id = $1", [form.id]);
    await page.goto('/'); await page.getByText('Dec 11, 2026').first().waitFor();
    passed('The time zone decides the day a list shows');

    for (const bad of [{ timeZone: 'Moon/Base' }, { name: ' ' }, { logo: 'aGVsbG8=' }, { ownerId: 'x' }, {}]) await json(await owner.request.patch('/api/workspace', { headers, data: bad }), 400);
    await json(await owner.request.patch('/api/workspace', { headers: { origin: 'https://wrong.example' }, data: { name: 'No' } }), 403);
    await json(await out.request.patch('/api/me', { headers, data: { name: 'No' } }), 401);
    const theirs = await json(await stranger.request.get('/api/workspace')); assert.equal(theirs.name, null); assert.equal(theirs.timeZone, null);
    passed('Wrong values and other people change nothing');

    await page.goto('/settings/notifications'); const alerts = page.getByRole('switch', { name: 'Customer feedback' }); await alerts.waitFor();
    if (await alerts.isEnabled()) {
      await alerts.click(); await page.getByText('Emails turned on').waitFor();
      await page.goto(`/forms/${form.id}/settings`); const own = page.getByRole('switch', { name: 'Email me new responses' }); await own.waitFor(); assert.equal(await own.isChecked(), true);
      await page.goto('/settings/notifications'); await alerts.waitFor(); assert.equal(await alerts.isChecked(), true);
      await alerts.click(); await page.getByText('Emails turned off').waitFor();
      passed('Emails are switched per form, and the form’s own settings agree');
    } else { await page.getByText('Email is not available right now').waitFor(); passed('Without email the switches say why they are off'); }

    await page.goto('/settings/appearance'); const dark = () => page.evaluate(() => document.documentElement.classList.contains('dark'));
    await page.getByRole('radio', { name: 'Dark' }).check(); assert.equal(await dark(), true); await page.reload(); assert.equal(await dark(), true);
    await page.getByRole('radio', { name: 'Light' }).check(); assert.equal(await dark(), false);
    await page.getByRole('radio', { name: 'Same as computer' }).check(); await page.emulateMedia({ colorScheme: 'dark' }); await page.waitForFunction(() => document.documentElement.classList.contains('dark')); await page.emulateMedia({ colorScheme: 'light' }); await page.waitForFunction(() => !document.documentElement.classList.contains('dark'));
    passed('The theme is kept on this device or follows the computer');

    await page.goto('/settings/password'); const open = page.getByRole('button', { name: 'Change password' }); await open.click();
    const dialog = page.getByRole('dialog', { name: 'Change password' });
    await dialog.getByRole('textbox', { name: 'Current password' }).fill('Wrong fictional password'); await dialog.getByRole('textbox', { name: 'New password' }).fill(changed); await dialog.getByRole('button', { name: 'Change password' }).click();
    await dialog.getByText('Your current password is not right.').waitFor(); assert.equal((await second.request.get('/api/me')).status(), 200);
    await dialog.getByRole('textbox', { name: 'Current password' }).fill(password); await dialog.getByRole('button', { name: 'Change password' }).click();
    await dialog.waitFor({ state: 'detached' }); await page.getByText('Password changed').waitFor();
    await page.reload(); await page.getByRole('heading', { name: 'Password' }).waitFor();
    assert.equal((await owner.request.get('/api/me')).status(), 200); assert.equal((await second.request.get('/api/me')).status(), 401);
    await json(await out.request.post('/api/auth/sign-in/email', { headers, data: { email, password } }), 401); await json(await out.request.post('/api/auth/sign-in/email', { headers, data: { email, password: changed } }));
    passed('A new password keeps this device signed in and signs out every other one');
    assert.deepEqual(errors, []);
    console.log('SETTINGS_PASSED');
  } finally { await db.query('DELETE FROM "user" WHERE email = ANY($1::text[])', [[email, otherEmail]]); await browser.close(); await db.end(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
