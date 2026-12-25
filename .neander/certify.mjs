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
async function app(path, expected = 200, method = 'GET', body, sessionCookie = cookie) {
  const headers = { Origin: origin.origin };
  if (sessionCookie) headers.Cookie = sessionCookie;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(new URL(path, origin), {
    method, headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(20_000),
  });
  assert.equal(response.status, expected, `${method} ${path}`);
  return response;
}

async function mailbox(path, deadline = Infinity) {
  const response = await fetch(new URL(path, 'https://api.mail.tm'), {
    headers: { Authorization: `Bearer ${mailToken}` }, redirect: 'error',
    signal: AbortSignal.timeout(Math.min(15_000, Math.max(1, deadline - Date.now()))),
  });
  assert.equal(response.status, 200, 'Read the disposable mailbox');
  return response.json();
}

function resetToken(message) {
  if (!message.to.some(item => item.address === inbox)) return;
  const textLinks = message.text?.match(/https:\/\/[^\s<>"]+/gi) ?? [];
  const htmlLinks = (message.html ?? []).flatMap(html =>
    Array.from(html.matchAll(/<a\b[^>]*?\shref\s*=\s*(["'])(.*?)\1/gi), match => match[2].replaceAll('&amp;', '&')));
  for (const link of [...textLinks, ...htmlLinks]) {
    if (!URL.canParse(link)) continue;
    const url = new URL(link);
    if (url.origin !== origin.origin || url.pathname !== '/reset-password' ||
      url.username || url.password || url.search) continue;
    const tokens = new URLSearchParams(url.hash.slice(1)).getAll('token');
    if (tokens.length === 1 && /^[A-Za-z0-9_-]{10,512}$/.test(tokens[0])) return tokens[0];
  }
}

function sessionCookie(response) {
  return response.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ');
}

async function signInOwner(password, ownerId, originalCookie) {
  const response = await app('/api/auth/sign-in/email', 200, 'POST', { email: inbox, password }, null);
  const freshCookie = sessionCookie(response);
  assert.ok(freshCookie, 'Replacement password sign-in establishes a session');
  assert.ok(freshCookie !== originalCookie, 'Replacement password sign-in creates a fresh session');
  assert.ok((await getSession(freshCookie))?.user?.id === ownerId, 'The fresh session belongs to the original owner');
  return freshCookie;
}

async function getSession(sessionCookie) {
  return (await app('/api/auth/get-session', 200, 'GET', undefined, sessionCookie)).json();
}

async function prepareCsvFixture(formId, title) {
  const path = `/api/forms/${formId}`;
  const publicPath = `/api/public/forms/${formId}`;
  const [first, second, arrival] = [randomUUID(), randomUUID(), randomUUID()].sort();
  const blocks = [[first, 'Name'], [second, 'Name'], [arrival, 'Arrival']].map(([id, label]) => ({
    id, label, type: 'short_text', required: false,
  }));
  async function submit(version, answers) {
    await app(path, 200, 'PATCH', { title, blocks: version });
    await app(path + '/publish', 200, 'POST', {});
    const { revision } = await (await app(publicPath, 200, 'GET', undefined, null)).json();
    await app(publicPath, 201, 'POST', { revision, answers }, null);
  }
  await submit(blocks, { [first]: 'Pat', [second]: 'Sam', [arrival]: 'Noon' });
  await submit([{ ...blocks[0], label: 'Guest name' }, ...blocks.slice(1)], {
    [first]: '+1 "quoted"', [second]: 'Jo', [arrival]: 'Evening',
  });
  return { formId, first, second, arrival };
}

async function checkResponseExport(formId, title) {
  const path = `/api/forms/${formId}`;
  const publicPath = `/api/public/forms/${formId}`;
  const attendance = { id: randomUUID(), type: 'single_choice', label: 'Attending?', required: true, options: ['Yes', 'No'] };
  const meal = { id: randomUUID(), type: 'short_text', label: 'Meal preference', required: false, followUp: { controllerId: attendance.id, equals: 'Yes' } };

  async function publish(blocks) {
    await app(path, 200, 'PATCH', { title, blocks });
    await app(path + '/publish', 200, 'POST', {});
    const { revision } = await (await app(publicPath, 200, 'GET', undefined, null)).json();
    assert.ok(revision, 'Published response fixture has a revision');
    return revision;
  }
  const previous = await publish([attendance]);
  await app(publicPath, 201, 'POST', { revision: previous, answers: { [attendance.id]: 'Yes' } }, null);
  const current = await publish([attendance, meal]);
  for (const answer of ['No', 'Yes']) {
    await app(publicPath, 201, 'POST', { revision: current, answers: { [attendance.id]: answer } }, null);
  }

  const readCsv = async query => {
    const csv = await (await app(path + '/export' + query)).text();
    const [header, ...rows] = csv.trimEnd().split('\r\n');
    assert.equal(rows.length, 3, 'CSV includes all three staged responses');
    return { header, rows };
  };
  const normal = await readCsv('');
  const heading = `"Meal preference [${meal.id}]"`;
  assert.ok(normal.header.endsWith(heading) && normal.rows.every(row => row.endsWith(',""')),
    'Default CSV retains the historical heading and blank meal answers');
  const detailed = await readCsv('?answerStatus=1');
  assert.ok(detailed.header.endsWith(`${heading},"Meal preference [${meal.id}] status"`), 'Opt-in CSV includes a meal status column');
  assert.deepEqual(detailed.rows.map(row => row.split(',').slice(-4).join(',')).sort(), [
    '"No","Answered","","Hidden"',
    '"Yes","Answered","","Absent from version"',
    '"Yes","Answered","","Visible unanswered"',
  ], 'Staged CSV distinguishes hidden, visible unanswered and absent from the form version');
}

async function prepareHistoricalCsvFixture(formId, title) {
  const path = `/api/forms/${formId}`;
  const publicPath = `/api/public/forms/${formId}`;
  const guestCount = { id: randomUUID(), type: 'number', label: 'Guest count', required: true };
  const sameLabel = { ...guestCount, id: randomUUID(), label: 'Number of guests' };

  await app(path, 200, 'PATCH', { title, blocks: [guestCount] });
  await app(path + '/publish', 200, 'POST', {});
  const published = await (await app(publicPath, 200, 'GET', undefined, null)).json();
  await app(publicPath, 201, 'POST', { revision: published.revision, answers: { [guestCount.id]: 2 } }, null);

  await app(path, 200, 'PATCH', { title, blocks: [{ ...guestCount, label: 'Number of guests' }, sameLabel] });
  const stillPublished = await (await app(publicPath, 200, 'GET', undefined, null)).json();
  assert.equal(stillPublished.blocks[0].label, 'Guest count', 'Saved question wording stays private');
  await app(path + '/publish', 200, 'POST', {});
  const republished = await (await app(publicPath, 200, 'GET', undefined, null)).json();
  await app(publicPath, 201, 'POST', { revision: republished.revision, answers: { [guestCount.id]: 3, [sameLabel.id]: 4 } }, null);

  return { formId, questionId: guestCount.id, otherQuestionId: sameLabel.id };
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
const originalCookie = sessionCookie(account);
cookie = originalCookie;
assert.ok(cookie, 'Managed sign-up establishes a session');

let formId;
const browserFormIds = [];
let emailId;
let replacementPassword;
let journeyPassed = false;
try {
  const session = await getSession();
  assert.equal(session?.user?.id, user.id);

  const form = await (await app('/api/forms', 201, 'POST', { starter: 'feedback' })).json();
  assert.ok(form.id);
  formId = form.id;
  const path = `/api/forms/${formId}`;
  const publicPath = `/api/public/forms/${formId}`;
  const title = 'Staging feedback ' + randomUUID();
  await app(path + '/rename', 200, 'POST', { title });
  await app(path + '/publish', 200, 'POST', {});
  const published = await (await app(publicPath)).json();
  assert.equal(published.title, title);
  const stored = await (await app(path)).json();
  assert.equal(stored.draft.title, title);
  assert.equal(stored.isPublished, true);

  const revisedTitle = title + ' revised';
  await app(path + '/rename', 200, 'POST', { title: revisedTitle });
  const stillPublished = await (await app(publicPath)).json();
  assert.equal(stillPublished.title, title, 'Saved edits stay private');
  await app(path + '/publish', 200, 'POST', {});
  const republished = await (await app(publicPath)).json();
  assert.equal(republished.title, revisedTitle, 'The owner can republish');
  await checkResponseExport(formId, revisedTitle);

  const existing = new Set((await mailbox('/messages'))['hydra:member'].map(message => message.id));
  await app('/api/auth/request-password-reset', 200, 'POST', { email: inbox });
  const deadline = Date.now() + 150_000;
  let token;
  while (!emailId && Date.now() < deadline) {
    for (const summary of (await mailbox('/messages', deadline))['hydra:member']) {
      if (Date.now() >= deadline) break;
      if (existing.has(summary.id) || !/password/i.test(summary.subject)) continue;
      const message = await mailbox('/messages/' + encodeURIComponent(summary.id), deadline);
      token = resetToken(message);
      if (token && Date.now() < deadline) {
        emailId = message.id;
        break;
      }
      existing.add(summary.id);
    }
    if (!emailId && Date.now() < deadline) await pause(Math.min(3_000, deadline - Date.now()));
  }
  assert.ok(emailId, 'Fold delivers a password reset email for this deployment');

  replacementPassword = `Fold-${randomUUID()}`;
  const reset = await app('/api/auth/reset-password', 200, 'POST', { token, newPassword: replacementPassword }, null);
  assert.ok((await reset.json()).status === true, 'Fold confirms password reset');
  cookie = await signInOwner(replacementPassword, user.id, originalCookie);
  const recoveredForm = await (await app(path)).json();
  assert.ok(recoveredForm.id === formId && recoveredForm.draft.title === revisedTitle,
    'The original owner can still access the same saved form');

  if (process.env.NEANDER_CERTIFICATION_BROWSER_PROFILE) {
    const { checkBuilder } = await import('/clone-browser.mjs');
    const lodging = { id: randomUUID(), type: 'single_choice', label: 'Need lodging?', options: ['Yes', 'No'], required: true };
    const nights = { id: randomUUID(), type: 'number', label: 'Nights', required: true };
    const adjustment = { id: randomUUID(), type: 'number', label: 'Adjustment', required: true };
    await app(path, 200, 'PATCH', { title: revisedTitle, blocks: [lodging, nights, adjustment] });
    // The republish journey stores responses on its own form.
    const browserForm = await (await app('/api/forms', 201, 'POST', { starter: 'feedback' })).json();
    assert.ok(browserForm.id);
    browserFormIds.push(browserForm.id);
    const browserPath = `/api/forms/${browserForm.id}`;
    const browserTitle = 'Staging republish review ' + randomUUID();
    await app(browserPath + '/rename', 200, 'POST', { title: browserTitle });
    await app(browserPath + '/publish', 200, 'POST', {});

    for (const fixture of ['readable headings', 'historical responses']) {
      const csvForm = await (await app('/api/forms', 201, 'POST', {})).json();
      assert.ok(csvForm.id && csvForm.id !== formId && !browserFormIds.includes(csvForm.id),
        `The ${fixture} fixture uses a separate form`);
      browserFormIds.push(csvForm.id);
    }
    const [republishFormId, readableFormId, historicalFormId] = browserFormIds;
    const csvFixture = await prepareCsvFixture(readableFormId, 'Staging guest list');
    const historicalFixture = await prepareHistoricalCsvFixture(historicalFormId, 'Staging guest count ' + randomUUID());
    await checkBuilder(origin.origin, cookie, { title: revisedTitle, lodging, nights, republishFormId, csvFixture, historicalFixture });
  }

  journeyPassed = true;
} finally {
  try {
    try {
      if (formId) {
        // A reset can revoke the original session even if the probe fails before sign-in.
        if (replacementPassword && cookie === originalCookie && (await getSession())?.user?.id !== user.id) {
          cookie = await signInOwner(replacementPassword, user.id, originalCookie);
        }
        const archives = await Promise.allSettled(
          [formId, ...browserFormIds].map(id => app(`/api/forms/${id}/archive`, 200, 'POST', {})),
        );
        const failure = archives.find(result => result.status === 'rejected');
        if (failure) throw failure.reason;
      }
    } finally {
      await app('/api/auth/sign-out', 200, 'POST', {});
    }
  } catch (error) {
    if (journeyPassed) throw error;
    console.error('Fold certification cleanup also failed');
  }
}

await writeFile(process.argv[2], JSON.stringify({
  auth: { status: 'passed', reference: `user:${user.id}` },
  database: { status: 'passed', reference: `form:${formId}` },
  email: { status: 'passed', reference: `message:${emailId}` },
}));
