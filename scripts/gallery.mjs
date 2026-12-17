// Disposable loopback app, official auth emulator and fictional template seed.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import pg from 'pg';
import { chromium } from 'playwright';
import { startNativeFixtures } from './test-native-services.mjs';

const run = promisify(execFile);
const secret = () => randomBytes(24).toString('hex');
const password = secret();
const registration = "f01d0000-0000-4000-8000-000000000002";
const feedback = "f01d0000-0000-4000-8000-000000000001";
const env = { PATH: process.env.PATH, HOME: process.env.HOME, CI: 'true', TZ: 'UTC',
  DEMO_PASSWORD: secret(), FOLD_APP_SECRET: secret(), NEXT_TELEMETRY_DISABLED: '1' };
async function ready(check) {
  for (let i = 0; i < 120; i++) {
    if (await check()) return;
    await delay(500);
  }
  throw Error('Gallery service failed to start');
}
const { stdout } = await run('docker', ['run','--rm','-d','-p','127.0.0.1::5432',
  '-e','POSTGRES_PASSWORD','postgres:16-alpine'], { env: {...process.env, POSTGRES_PASSWORD: password} });
const id = stdout.trim();
let fixtures, server, browser;
try {
  const binding = await run('docker', ['port',id,'5432/tcp']);
  const port = Number(binding.stdout.trim().split(':').at(-1));
  assert(Number.isInteger(port) && port > 0);
  env.DATABASE_URL = 'postgres://postgres:' + password + '@127.0.0.1:' + port + '/postgres';
  await ready(() => run('docker',['exec',id,'pg_isready','-h','127.0.0.1','-U','postgres']).then(()=>true,()=>false));
  const socket = createServer();
  await new Promise(resolve => socket.listen(0,'127.0.0.1',resolve));
  env.PORT = String(socket.address().port);
  await new Promise(resolve => socket.close(resolve));
  env.HOSTNAME = '127.0.0.1';
  env.FOLD_APP_URL = 'http://127.0.0.1:' + env.PORT;
  for (const task of ['db:migrate','db:seed','build']) {
    await run('pnpm',['run',task],{env, maxBuffer: 8_000_000});
  }
  const db = new pg.Client({ connectionString: env.DATABASE_URL });
  await db.connect();
  try {
    await db.query(`UPDATE forms SET created_at='2026-03-01',updated_at='2026-03-01'::date + right(id::text,1)::int;
      WITH ranked AS (SELECT id,row_number() OVER(ORDER BY answers::text) AS n FROM responses)
      UPDATE responses SET created_at='2026-03-04'::date + ranked.n::int FROM ranked WHERE responses.id=ranked.id`);
    const {rows:[{published}]} = await db.query('SELECT published FROM forms WHERE id=$1',[registration]);
    published.blocks.push({id:"f01d0000-0000-4000-8000-000000000205", type:"short_text", label:"What would you like to prototype?", required:false, followUp:{controllerId:published.blocks[2].id,equals:"Prototyping"}});
    await db.query("UPDATE forms SET published=$1,draft=$1 WHERE id=$2",[published,registration]);
  } finally { await db.end(); }
  fixtures = await startNativeFixtures({withSharedCredentials:false});
  server = spawn(process.execPath,['.next/standalone/server.js'],{env:{...env,...fixtures.environment,NODE_ENV:'production'},stdio:'inherit'});
  await ready(() => fetch(env.FOLD_APP_URL+'/api/health').then(r=>r.ok,()=>false));
  browser = await chromium.launch();
  await gallery(browser);
} finally {
  server?.kill();
  await Promise.allSettled([browser?.close(), fixtures?.close(), run('docker',['stop','-t','1',id])]);
}

async function gallery(browser) {
  await mkdir('.neander/screenshots',{recursive:true});
  const page = await browser.newPage({baseURL:env.FOLD_APP_URL, viewport:{width:1440,height:960},
    locale:'en-US',timezoneId:'UTC',reducedMotion:'reduce'});
  async function capture(name, target, { keepFocus = false, settlePaint = false } = {}) {
    await target.first().waitFor();
    await page.mouse.move(1,1);
    await page.evaluate(async ({ keepFocus, settlePaint }) => {
      await document.fonts.ready;
      if (!keepFocus) document.activeElement?.blur();
      if (settlePaint) {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }
    }, { keepFocus, settlePaint });
    await page.screenshot({path:'.neander/screenshots/'+name+'.png',animations:'disabled',caret:'hide'});
  }
  // The shell fetches the owner profile independently of the page content.
  const owner = page.getByRole('button', { name: 'AM Account menu for Alex Morgan', exact: true });
  await page.goto('/');
  await page.getByLabel('Email',{exact:true}).fill('owner@fold.test');
  await page.getByLabel('Password',{exact:true}).fill(env.DEMO_PASSWORD);
  await page.getByRole('button',{name:'Log in',exact:true}).click();
  await owner.waitFor();
  const activeForms = page.getByRole('tabpanel', { name: 'Active forms', exact: true });
  for (const title of ['Project enquiry', 'Workshop registration', 'Customer feedback']) {
    await activeForms.getByRole('heading', { name: title, exact: true }).waitFor();
  }
  // Let the full card grid paint after fonts load and focus leaves the sign-in flow.
  await capture('cover', activeForms, { settlePaint: true });
  await page.getByRole('button',{name:'New form',exact:true}).click();
  await capture('start-form',page.getByRole('dialog',{name:'Start your next form'}));
  await page.goto('/forms/'+feedback);
  // Activate without hovering the tab. Wait for its icon's final paint after blur.
  const settingsTab = page.getByRole('tab', { name: 'Settings', exact: true });
  await settingsTab.press('Enter');
  await owner.waitFor();
  const settings = page.getByRole('tabpanel', { name: 'Settings', exact: true });
  await settings.getByRole('button', { name: 'Classic', exact: true, pressed: true }).waitFor();
  await page.getByRole('region', { name: 'Draft preview', exact: true })
    .getByRole('heading', { name: 'Customer feedback', exact: true }).waitFor();
  await settingsTab.evaluate(async tab => {
    tab.blur();
    await Promise.all(tab.getAnimations({ subtree: true }).map(animation => animation.finished));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await capture('appearance', settings.getByRole('button', { name: 'Meadow', exact: true }));
  await page.goto('/forms/'+feedback+'/responses');
  await owner.waitFor();
  await page.getByRole('navigation', { name: 'Breadcrumb', exact: true })
    .getByRole('link', { name: 'Customer feedback', exact: true }).waitFor();
  await capture('responses',page.getByText('3 responses',{exact:true}));
  await page.getByRole('tab',{name:'Summary',exact:true}).click();
  await capture('summary',page.getByRole('region',{name:'Answer summaries'}).getByText('Clarity',{exact:true}));
  await page.goto('/f/'+registration);
  const workshop = page.getByRole('combobox', { name: 'Workshop', exact: true });
  const followUp = page.getByRole('textbox', { name: /^What would you like to prototype\?/ });
  await capture('registration', workshop);
  assert.equal(await followUp.count(), 0, 'The follow-up starts hidden');
  // Use the keyboard so the closed select has a consistent visible focus ring.
  await workshop.press('Enter');
  await page.getByRole('option', { name: 'Prototyping', exact: true }).press('Enter');
  await page.getByRole('listbox', { includeHidden: true }).waitFor({ state: 'detached' });
  await workshop.filter({ hasText: 'Prototyping' }).and(page.locator(':focus-visible')).waitFor();
  await capture('conditional-follow-up', followUp, { keepFocus: true });
}
