import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';

const origin = new URL(process.env.NEANDER_CERTIFICATION_ORIGIN);
assert.equal(origin.href, origin.origin + '/');
assert.equal(origin.protocol, 'https:');
const inbox = process.env.NEANDER_CERTIFICATION_INBOX;
const mailToken = process.env.NEANDER_CERTIFICATION_MAIL_TOKEN;
assert.ok(inbox && mailToken, 'Require the disposable staging inbox');

let cookie;
async function app(path, expected = 200, method = 'GET', body) {
  const headers = { Origin: origin.origin };
  if (cookie) headers.Cookie = cookie;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(new URL(path, origin), {
    method, headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(20_000),
  });
  assert.equal(response.status, expected, `${method} ${path}`);
  return response;
}

async function mailbox(path) {
  const response = await fetch(new URL(path, 'https://api.mail.tm'), {
    headers: { Authorization: `Bearer ${mailToken}` }, redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, 200, 'Read the disposable mailbox');
  return response.json();
}

const ready = await app('/ready');
assert.equal(await ready.text(), '');
assert.equal(ready.headers.has('set-cookie'), false);
await app('/api/forms', 401);

const account = await app('/api/auth/sign-up/email', 200, 'POST', {
  name: 'Fictional Fold reviewer', email: inbox, password: `Fold-${randomUUID()}`,
});
const { user } = await account.json();
assert.ok(user?.id);
cookie = account.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ');
assert.ok(cookie, 'Managed sign-up establishes a session');

let formId;
let emailId;
try {
  const session = await (await app('/api/auth/get-session')).json();
  assert.equal(session?.user?.id, user.id);

  const form = await (await app('/api/forms', 201, 'POST', { starter: 'feedback' })).json();
  assert.ok(form.id);
  formId = form.id;
  const path = `/api/forms/${formId}`;
  const title = 'Staging feedback ' + randomUUID();
  await app(path + '/rename', 200, 'POST', { title });
  await app(path + '/publish', 200, 'POST', {});
  const published = await (await app(`/api/public/forms/${formId}`)).json();
  assert.equal(published.title, title);
  const stored = await (await app(path)).json();
  assert.equal(stored.draft.title, title);
  assert.equal(stored.isPublished, true);

  if (process.env.NEANDER_CERTIFICATION_BROWSER_PROFILE) {
    const { checkDashboard } = await import('/clone-browser.mjs');
    await checkDashboard(origin.origin, cookie, title);
  }

  const revisedTitle = title + ' revised';
  await app(path + '/rename', 200, 'POST', { title: revisedTitle });
  assert.equal((await (await app(`/api/public/forms/${formId}`)).json()).title, title, 'Saved edits stay private');
  await app(path + '/publish', 200, 'POST', {});
  assert.equal((await (await app(`/api/public/forms/${formId}`)).json()).title, revisedTitle, 'The owner can republish');

  const existing = new Set((await mailbox('/messages'))['hydra:member'].map(message => message.id));
  await app('/api/auth/request-password-reset', 200, 'POST', { email: inbox });
  const deadline = Date.now() + 150_000;
  while (!emailId && Date.now() < deadline) {
    for (const summary of (await mailbox('/messages'))['hydra:member']) {
      if (existing.has(summary.id) || !/password/i.test(summary.subject)) continue;
      const message = await mailbox('/messages/' + encodeURIComponent(summary.id));
      const content = [message.text, ...(message.html || [])].join('\n');
      if (content.includes(origin.origin + '/reset-password') && message.to.some(item => item.address === inbox)) {
        emailId = message.id;
        break;
      }
      existing.add(summary.id);
    }
    if (!emailId) await pause(3_000);
  }
  assert.ok(emailId, 'Fold delivers a password reset email for this deployment');
} finally {
  try {
    if (formId) await app(`/api/forms/${formId}/archive`, 200, 'POST', {});
  } finally {
    await app('/api/auth/sign-out', 200, 'POST', {});
  }
}

await writeFile(process.argv[2], JSON.stringify({
  auth: { status: 'passed', reference: `user:${user.id}` },
  database: { status: 'passed', reference: `form:${formId}` },
  email: { status: 'passed', reference: `message:${emailId}` },
}));
