import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const origin = 'https://fold.example.invalid';
const inbox = 'owner@example.invalid';
const token = 'fictional-reset-code';
const oldCookie = 'session=original';
const newCookie = 'session=replacement';
const resetUrl = origin + '/reset-password#token=' + token;
const receipt = 'receipt.json';
const subject = 'Reset your Neander Form Builder password';

async function runProbe(t, {
  htmlOnly = false, failFirstSignIn = false, lateDelivery = false, recoveredOwner = 'owner', recoveredForm = 'form',
  failSignOut = false, browser = false,
} = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'fold-certify-'));
  const result = join(directory, receipt);
  const originalArgument = process.argv[2];
  const env = {
    NEANDER_CERTIFICATION_ORIGIN: origin,
    NEANDER_CERTIFICATION_INBOX: inbox,
    NEANDER_CERTIFICATION_MAIL_TOKEN: 'fictional-mailbox-credential',
    NEANDER_CERTIFICATION_BROWSER_PROFILE: browser ? 'chromium' : undefined,
  };
  const previous = Object.keys(env).map(key => [key, process.env[key]]);
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  process.argv[2] = result;
  t.after(async () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (originalArgument === undefined) process.argv.splice(2);
    else process.argv[2] = originalArgument;
    await rm(directory, { recursive: true, force: true });
  });

  const calls = [];
  const messages = [];
  const submissions = [];
  const guestListResponses = [];
  let guestListRevision = 0;
  let feedbackResponses = 0;
  let title;
  let published;
  let draftBlocks;
  let publishedBlocks;
  let revision = 0;
  let initialPassword;
  let replacementPassword;
  let requested = false;
  let signIns = 0;
  const resetRequestedAt = Date.now();
  let now = resetRequestedAt;
  if (lateDelivery) t.mock.method(Date, 'now', () => now);
  const json = (payload = {}, status = 200) => Response.json(payload, { status });
  const session = cookie => Response.json({ user: { id: 'owner' } }, { headers: { 'Set-Cookie': cookie } });

  t.mock.method(globalThis, 'fetch', async (url, { method, headers, body, redirect }) => {
    const { pathname } = url;
    assert.equal(redirect, 'error');
    if (url.origin === 'https://api.mail.tm') {
      assert.ok(headers.Authorization === 'Bearer ' + env.NEANDER_CERTIFICATION_MAIL_TOKEN);
      assert.ok(!headers.Cookie);
      if (pathname === '/messages') {
        const ids = requested ? ['old', 'wrong-recipient', 'wrong-origin', 'wrong-path', 'fresh'] : ['old'];
        return json({ 'hydra:member': ids.map(id => ({ id, subject })) });
      }
      const id = pathname.split('/').at(-1);
      messages.push(id);
      const links = {
        'wrong-recipient': resetUrl,
        'wrong-origin': 'https://outside.example.invalid/?next=' + resetUrl,
        'wrong-path': origin + '/reset-password/other#token=' + token,
        fresh: resetUrl,
      };
      if (lateDelivery && id === 'fresh') now = resetRequestedAt + 150_001;
      return json({
        id,
        to: [{ address: id === 'wrong-recipient' ? 'other@example.invalid' : inbox }],
        ...(htmlOnly ? { html: [`<a href="${links[id]}">Reset password</a>`] } : { text: links[id] }),
      });
    }

    assert.ok(url.origin === origin && !url.hash);
    if (!['/api/forms/status-form/export', '/api/forms/form/responses'].includes(pathname)) assert.equal(url.search, '');
    assert.ok(!headers.Authorization);
    const action = method + ' ' + pathname;
    calls.push(action);
    const data = body ? JSON.parse(body) : {};
    switch (action) {
      case 'GET /ready':
        return new Response('');
      case 'GET /api/forms':
        return json({}, 401);
      case 'POST /api/auth/sign-up/email':
        assert.ok(data.email === inbox && !headers.Cookie);
        initialPassword = data.password;
        return session(oldCookie);
      case 'GET /api/auth/get-session':
        if (replacementPassword && headers.Cookie === oldCookie) return json(null);
        assert.ok(headers.Cookie === (replacementPassword ? newCookie : oldCookie));
        return json({ user: { id: replacementPassword ? recoveredOwner : 'owner' } });
      case 'POST /api/forms':
        assert.ok(headers.Cookie === oldCookie);
        if (data.starter === 'feedback') return json({ id: 'form' }, 201);
        return json({ id: browser && !calls.includes('POST /api/forms/csv-form/archive') ? 'csv-form' : 'status-form' }, 201);
      case 'POST /api/forms/form/rename':
        title = data.title;
        return json();
      case 'PATCH /api/forms/status-form':
        assert.equal(headers.Cookie, oldCookie);
        draftBlocks = data.blocks;
        return json();
      case 'POST /api/forms/form/publish':
        published = title;
        return json();
      case 'POST /api/forms/status-form/publish':
        publishedBlocks = draftBlocks;
        revision++;
        return json();
      case 'GET /api/public/forms/form':
        return json({ title: published, confirmation: 'Thanks for sharing your feedback!' });
      case 'GET /api/public/forms/status-form':
        return json({ revision: String(revision) });
      case 'POST /api/public/forms/form':
        assert.ok(browser && !headers.Cookie);
        feedbackResponses++;
        return json({ success: true }, 201);
      case 'GET /api/forms/form/responses':
        assert.equal(headers.Cookie, oldCookie);
        assert.equal(url.search, '?page=1');
        return json({ total: feedbackResponses });
      case 'PATCH /api/forms/csv-form':
        assert.equal(headers.Cookie, oldCookie);
        return json();
      case 'POST /api/forms/csv-form/publish':
        assert.equal(headers.Cookie, oldCookie);
        guestListRevision++;
        return json();
      case 'GET /api/public/forms/csv-form':
        assert.ok(!headers.Cookie);
        return json({ revision: String(guestListRevision) });
      case 'POST /api/public/forms/csv-form':
        assert.ok(!headers.Cookie);
        assert.equal(data.revision, String(guestListRevision));
        guestListResponses.push(Object.values(data.answers));
        return json({ success: true }, 201);
      case 'POST /api/public/forms/status-form': {
        assert.ok(!headers.Cookie);
        assert.equal(data.revision, String(revision));
        const [attendance, meal] = publishedBlocks;
        const choice = data.answers[attendance.id];
        assert.deepEqual(data.answers, { [attendance.id]: choice });
        submissions.push({ choice, hasMeal: Boolean(meal) });
        return json({ success: true }, 201);
      }
      case 'GET /api/forms/status-form/export': {
        assert.equal(headers.Cookie, oldCookie);
        assert.deepEqual(submissions, [
          { choice: 'Yes', hasMeal: false },
          { choice: 'No', hasMeal: true },
          { choice: 'Yes', hasMeal: true },
        ]);
        assert.ok(url.search === '' || url.search === '?answerStatus=1');
        const status = Boolean(url.search);
        const [, meal] = publishedBlocks;
        const heading = `Meal preference [${meal.id}]`;
        const rows = submissions.map(({ choice, hasMeal }) => {
          if (!status) return `"${choice}",""`;
          const label = hasMeal ? (choice === 'No' ? 'Hidden' : 'Visible unanswered') : 'Absent from version';
          return `"${choice}","Answered","","${label}"`;
        });
        return new Response([`"${heading}"${status ? `,"${heading} status"` : ''}`, ...rows, ''].join('\r\n'));
      }
      case 'GET /api/forms/form':
        assert.ok(headers.Cookie === (replacementPassword ? newCookie : oldCookie));
        if (replacementPassword && recoveredOwner !== 'owner') return json({}, 404);
        return json({ id: replacementPassword ? recoveredForm : 'form', draft: { title }, isPublished: true });
      case 'POST /api/auth/request-password-reset':
        assert.ok(data.email === inbox);
        requested = true;
        return json();
      case 'POST /api/auth/reset-password':
        assert.ok(!headers.Cookie && data.token === token);
        assert.ok(data.newPassword.length >= 10 && data.newPassword !== initialPassword);
        replacementPassword = data.newPassword;
        return json({ status: true });
      case 'POST /api/auth/sign-in/email':
        assert.ok(!headers.Cookie && data.email === inbox && data.password === replacementPassword);
        signIns += 1;
        return failFirstSignIn && signIns === 1 ? json({}, 503) : session(newCookie);
      case 'POST /api/forms/form/archive':
        if (replacementPassword && headers.Cookie === oldCookie) return json({}, 401);
        assert.ok(headers.Cookie === (replacementPassword ? newCookie : oldCookie));
        if (replacementPassword && recoveredOwner !== 'owner') return json({}, 404);
        return json();
      case 'POST /api/forms/status-form/archive':
      case 'POST /api/forms/csv-form/archive':
        assert.equal(headers.Cookie, oldCookie);
        return json();
      case 'POST /api/auth/sign-out':
        assert.ok(headers.Cookie === oldCookie || (headers.Cookie === newCookie && recoveredOwner === 'owner'));
        return failSignOut ? json({}, 503) : json();
      default:
        assert.fail('Unexpected certification request');
    }
  });

  if (browser) {
    // Stand in for Playwright at the runner's module boundary. Exercise the real
    // certification sequence and give the browser submission its normal effect.
    const browserStub = 'data:text/javascript,' + encodeURIComponent(`
      import assert from 'node:assert/strict';
      export async function checkDashboard(origin, cookie, { formId, confirmation, responseCount, csvFixture }) {
        assert.equal(cookie, ${JSON.stringify(oldCookie)});
        assert.equal(confirmation, 'Thanks for sharing your feedback!');
        assert.equal(csvFixture.formId, 'csv-form');
        assert.equal(await responseCount(), 0);
        const response = await fetch(new URL('/api/public/forms/' + formId, origin), {
          method: 'POST', headers: { Origin: origin }, redirect: 'error',
        });
        assert.equal(response.status, 201);
        assert.equal(await responseCount(), 1);
      }
    `);
    const hook = registerHooks({
      resolve(specifier, context, next) {
        if (specifier === '/clone-browser.mjs') return { url: browserStub, shortCircuit: true };
        return next(specifier, context);
      },
    });
    t.after(() => hook.deregister());
  }
  const probe = import(`../.neander/certify.mjs?${encodeURIComponent(t.name)}`);
  return { probe, result, calls, messages, submissions, guestListResponses };
}

test('certifies the browser submission and both CSV fixtures in sequence', async t => {
  const { probe, calls, submissions, guestListResponses } = await runProbe(t, { browser: true });
  await probe;
  assert.deepEqual(guestListResponses, [['Pat', 'Sam', 'Noon'], ['+1 "quoted"', 'Jo', 'Evening']]);
  assert.equal(submissions.length, 3);
  assert.deepEqual(calls.filter(call => /\/archive$|\/export$|POST \/api\/public\/forms\/form$/.test(call)), [
    'POST /api/public/forms/form',
    'POST /api/forms/csv-form/archive',
    'GET /api/forms/status-form/export',
    'GET /api/forms/status-form/export',
    'POST /api/forms/status-form/archive',
    'POST /api/forms/form/archive',
  ]);
});

for (const htmlOnly of [false, true]) {
  test(`certifies reset and existing owner access from ${htmlOnly ? 'HTML' : 'plain text'} mail`, async t => {
    const { probe, result, calls, messages } = await runProbe(t, { htmlOnly });
    await probe;
    assert.deepEqual(messages, ['wrong-recipient', 'wrong-origin', 'wrong-path', 'fresh']);
    assert.deepEqual(calls.slice(-6), [
      'POST /api/auth/reset-password', 'POST /api/auth/sign-in/email', 'GET /api/auth/get-session',
      'GET /api/forms/form', 'POST /api/forms/form/archive', 'POST /api/auth/sign-out',
    ]);
    assert.deepEqual(JSON.parse(await readFile(result, 'utf8')), {
      auth: { status: 'passed', reference: 'user:owner' },
      database: { status: 'passed', reference: 'form:form' },
      email: { status: 'passed', reference: 'message:fresh' },
    });
  });
}

test('archives and signs out after a replacement sign-in failure without certifying the run', async t => {
  const { probe, result, calls } = await runProbe(t, { failFirstSignIn: true });
  await assert.rejects(probe, /POST \/api\/auth\/sign-in\/email/);
  await assert.rejects(readFile(result), { code: 'ENOENT' });
  assert.deepEqual(calls.slice(-6), [
    'POST /api/auth/sign-in/email', 'GET /api/auth/get-session', 'POST /api/auth/sign-in/email',
    'GET /api/auth/get-session', 'POST /api/forms/form/archive', 'POST /api/auth/sign-out',
  ]);
});

test('rejects a reset message fetched after the delivery deadline and cleans up', async t => {
  const { probe, result, calls } = await runProbe(t, { lateDelivery: true });
  await assert.rejects(probe, /Fold delivers a password reset email for this deployment/);
  await assert.rejects(readFile(result), { code: 'ENOENT' });
  assert.deepEqual(calls.slice(-3), [
    'POST /api/auth/request-password-reset', 'POST /api/forms/form/archive', 'POST /api/auth/sign-out',
  ]);
});

test('rejects a different owner before reading or archiving with the replacement session', async t => {
  const { probe, result, calls } = await runProbe(t, { recoveredOwner: 'other-owner', failSignOut: true });
  await assert.rejects(probe, /The fresh session belongs to the original owner/);
  await assert.rejects(readFile(result), { code: 'ENOENT' });
  assert.deepEqual(calls.slice(calls.indexOf('POST /api/auth/reset-password') + 1), [
    'POST /api/auth/sign-in/email', 'GET /api/auth/get-session',
    'GET /api/auth/get-session', 'POST /api/auth/sign-in/email',
    'GET /api/auth/get-session', 'POST /api/auth/sign-out',
  ]);
});

test('rejects a different owner during cleanup and preserves the initial sign-in failure', async t => {
  const { probe, result, calls } = await runProbe(t, { failFirstSignIn: true, recoveredOwner: 'other-owner' });
  await assert.rejects(probe, /POST \/api\/auth\/sign-in\/email/);
  await assert.rejects(readFile(result), { code: 'ENOENT' });
  assert.deepEqual(calls.slice(calls.indexOf('POST /api/auth/reset-password') + 1), [
    'POST /api/auth/sign-in/email', 'GET /api/auth/get-session', 'POST /api/auth/sign-in/email',
    'GET /api/auth/get-session', 'POST /api/auth/sign-out',
  ]);
});

test('rejects a different saved form even when sign-in returns the original owner', async t => {
  const { probe, result, calls } = await runProbe(t, { recoveredForm: 'other-form' });
  await assert.rejects(probe, /The original owner can still access the same saved form/);
  await assert.rejects(readFile(result), { code: 'ENOENT' });
  assert.deepEqual(calls.slice(-3), [
    'GET /api/forms/form', 'POST /api/forms/form/archive', 'POST /api/auth/sign-out',
  ]);
});
