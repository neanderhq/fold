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
  const browserForm = { id: 'browser-form', title: '', published: false, responses: 0 };
  const csvForm = { id: 'csv-form', revision: 0, submissions: [] };
  let browserSession;
  let formsCreated = 0;
  let feedbackResponses = 0;
  const blankForms = ['status-form', 'builder-form', csvForm.id];
  let builderDraft;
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
        assert.equal(headers.Cookie, replacementPassword ? newCookie : oldCookie);
        if (Object.keys(data).length === 0) return json({ id: blankForms.shift() }, 201);
        assert.deepEqual(data, { starter: 'feedback' });
        return json({ id: formsCreated++ === 0 ? 'form' : browserForm.id }, 201);
      case 'POST /api/forms/form/rename':
        title = data.title;
        return json();
      case 'PATCH /api/forms/builder-form':
        assert.equal(headers.Cookie, newCookie);
        builderDraft = data;
        return json();
      case 'GET /api/forms/builder-form':
        assert.equal(headers.Cookie, newCookie);
        return json({ draft: builderDraft });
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
      case 'POST /api/forms/browser-form/rename':
        assert.equal(headers.Cookie, newCookie);
        browserForm.title = data.title;
        return json();
      case 'POST /api/forms/browser-form/publish':
        assert.equal(headers.Cookie, newCookie);
        browserForm.published = true;
        return json();
      case 'GET /api/public/forms/browser-form':
        assert.ok(browserForm.published);
        return json({ title: browserForm.title, revision: '1' });
      case 'POST /api/public/forms/browser-form':
        assert.ok(browserForm.published && !headers.Cookie);
        assert.equal(data.revision, '1');
        browserForm.responses++;
        return json({ success: true }, 201);
      case 'PATCH /api/forms/csv-form':
        assert.equal(headers.Cookie, newCookie);
        csvForm.draft = data;
        return json();
      case 'POST /api/forms/csv-form/publish':
        assert.equal(headers.Cookie, newCookie);
        csvForm.published = csvForm.draft;
        csvForm.revision++;
        return json();
      case 'GET /api/public/forms/csv-form':
        assert.ok(!headers.Cookie);
        return json({ ...csvForm.published, revision: String(csvForm.revision) });
      case 'POST /api/public/forms/csv-form':
        assert.ok(!headers.Cookie);
        assert.equal(data.revision, String(csvForm.revision));
        csvForm.submissions.push({ blocks: csvForm.published.blocks, answers: data.answers });
        return json({ success: true }, 201);
      case 'GET /api/public/forms/form':
        return json({ title: published, confirmation: 'Thanks for sharing your feedback!' });
      case 'GET /api/public/forms/status-form':
        return json({ revision: String(revision) });
      case 'POST /api/public/forms/form':
        assert.ok(browser && !headers.Cookie);
        feedbackResponses++;
        return json({ success: true }, 201);
      case 'GET /api/forms/form/responses':
        assert.equal(headers.Cookie, newCookie);
        assert.equal(url.search, '?page=1');
        return json({ total: feedbackResponses });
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
        return json({ id: replacementPassword ? recoveredForm : 'form', draft: { title, blocks: draftBlocks }, isPublished: true });
      case 'GET /api/forms/browser-form':
        assert.equal(headers.Cookie, newCookie);
        browserSession = headers.Cookie;
        return json({ title: browserForm.title });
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
      case 'POST /api/forms/browser-form/archive':
        assert.equal(headers.Cookie, replacementPassword ? newCookie : oldCookie);
        return json();
      case 'POST /api/forms/status-form/archive':
        assert.equal(headers.Cookie, oldCookie);
        return json();
      case 'POST /api/forms/builder-form/archive':
      case 'POST /api/forms/csv-form/archive':
        assert.equal(headers.Cookie, newCookie);
        return json();
      case 'POST /api/auth/sign-out':
        assert.ok(headers.Cookie === oldCookie || (headers.Cookie === newCookie && recoveredOwner === 'owner'));
        return failSignOut ? json({}, 503) : json();
      default:
        assert.fail('Unexpected certification request');
    }
  });

  if (browser) {
    // Stand in for Playwright while checking the session and all browser fixtures.
    const browserModule = `export async function checkBuilder(origin, cookie, { title, lodging, nights, formId, confirmation, responseCount, republishFormId, csvFixture }) {
      const { formId: csvId, first, second, arrival } = csvFixture;
      if (new Set(['builder-form', formId, csvId, republishFormId]).size !== 4 || !first || !second || !arrival) {
        throw new Error('Expected separate builder, republish and readable CSV fixtures');
      }
      const owner = { redirect: 'error', headers: { Cookie: cookie }, method: 'GET' };
      const { draft } = await (await fetch(new URL('/api/forms/builder-form', origin), owner)).json();
      const [choice, number, adjustment] = draft.blocks;
      if (draft.title !== title || choice.id !== lodging.id || number.id !== nights.id ||
          adjustment.type !== 'number' || !adjustment.required || adjustment.min !== undefined || adjustment.max !== undefined) {
        throw new Error('Expected lodging, nights and required unbounded adjustment on the builder draft');
      }
      const republish = await (await fetch(new URL('/api/forms/' + republishFormId, origin), owner)).json();
      const path = new URL('/api/public/forms/' + republishFormId, origin);
      const options = { redirect: 'error', headers: {} };
      const published = await (await fetch(path, { ...options, method: 'GET' })).json();
      if (!republish.title || published.title !== republish.title) throw new Error('Expected published republish fixture');
      for (const name of ['Earlier respondent', 'Optional respondent', 'Required respondent']) {
        const result = await fetch(path, {
          ...options, method: 'POST', body: JSON.stringify({ revision: published.revision, answers: { name } }),
        });
        if (result.status !== 201) throw new Error('Expected browser response to be stored');
      }
      if (confirmation !== 'Thanks for sharing your feedback!' || await responseCount() !== 0) {
        throw new Error('Expected a separate published confirmation fixture with no stored responses');
      }
      const feedback = new URL('/api/public/forms/' + formId, origin);
      const result = await fetch(feedback, { ...options, method: 'POST' });
      if (result.status !== 201 || await responseCount() !== 1) throw new Error('Expected one stored feedback response');
    }`;
    const hooks = registerHooks({
      resolve(specifier, context, nextResolve) {
        const url = specifier === '/clone-browser.mjs'
          ? 'data:text/javascript,' + encodeURIComponent(browserModule) : specifier;
        return nextResolve(url, context);
      },
    });
    t.after(() => hooks.deregister());
  }

  const probe = import(`../.neander/certify.mjs?${encodeURIComponent(t.name)}`);
  return { probe, result, calls, messages, browserForm, csvForm, submissions, browserSession: () => browserSession };
}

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

test('browser builder, preview confirmation, republish and CSV journeys share the recovered session and archive their fixtures', async t => {
  const { probe, result, calls, browserForm, csvForm, submissions, browserSession } = await runProbe(t, { browser: true });
  await probe;
  assert.equal(browserSession(), newCookie);
  assert.equal(browserForm.responses, 3);
  assert.deepEqual(csvForm.submissions.map(({ blocks, answers }) => [
    blocks.map(block => block.label), blocks.map(block => answers[block.id]),
  ]), [
    [['Name', 'Name', 'Arrival'], ['Pat', 'Sam', 'Noon']],
    [['Guest name', 'Name', 'Arrival'], ['+1 "quoted"', 'Jo', 'Evening']],
  ]);
  assert.equal(submissions.length, 3);
  assert.deepEqual(calls.filter(call => /\/archive$|\/export$|POST \/api\/public\/forms\/form$/.test(call)), [
    'GET /api/forms/status-form/export',
    'GET /api/forms/status-form/export',
    'POST /api/forms/status-form/archive',
    'POST /api/public/forms/form',
    'POST /api/forms/csv-form/archive',
    'POST /api/forms/form/archive',
    'POST /api/forms/browser-form/archive',
    'POST /api/forms/builder-form/archive',
  ]);
  assert.deepEqual(calls.slice(-4), [
    'POST /api/forms/form/archive', 'POST /api/forms/browser-form/archive',
    'POST /api/forms/builder-form/archive', 'POST /api/auth/sign-out',
  ]);
  assert.equal(JSON.parse(await readFile(result, 'utf8')).database.status, 'passed');
});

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
