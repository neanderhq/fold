import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { verifyBrowser } from '/certification-browser/probe.mjs';

export async function checkDashboard(origin, cookie, { title, formId, confirmation, responseCount, republishFormId, csvFixture }) {
  await verifyBrowser({ origin, cookie, scenario: 'fold-dashboard' }, async (page, check, networkErrors) => {
    const response = await page.goto('/', { waitUntil: 'load' });
    check('dashboard-navigation', response?.ok() ?? false);
    const fixture = page.getByRole('heading', { name: title, exact: true });
    await fixture.waitFor();
    check('saved-form-visible', await fixture.isVisible());
    const dashboard = page.getByRole('button', { name: 'New form', exact: true });
    check('dashboard-actions-visible', await dashboard.isVisible());
    check('dashboard-requests-succeeded', networkErrors() === 0);
    await checkCsvDownloads(page, check, csvFixture);
    await checkRepublish(page, check, republishFormId);
    check('republish-requests-succeeded', networkErrors() === 0);

    const publicPath = `/api/public/forms/${formId}`;
    let submissionRequests = 0;
    page.on('request', request => {
      if (request.method() === 'POST' && request.url() === origin + publicPath) submissionRequests++;
    });
    const initialCount = await responseCount();
    await page.goto(`/forms/${formId}`);
    const confirmationInput = page.getByLabel('Confirmation message', { exact: true });
    await page.getByRole('tab', { name: 'Settings', exact: true }).click();

    const view = page.getByRole('group', { name: 'Builder view', exact: true });
    const preview = page.getByRole('region', { name: 'Draft preview', exact: true });
    const status = preview.getByRole('status');
    const testSubmission = preview.getByRole('button', { name: 'Test submission', exact: true });
    const name = 'Fictional reviewer';
    const saved = 'Your response has been saved.';
    const previewOnly = 'Preview only — no response was stored.';
    const sampleLabel = 'Sample confirmation';

    if (await view.isVisible()) await view.getByRole('button', { name: 'Preview', exact: true }).click();
    await preview.getByRole('textbox', { name: /^Your name/ }).fill(name);
    await preview.getByRole('radio', { name: '5', exact: true }).click();
    await testSubmission.click();
    await status.getByText(previewOnly, { exact: true }).waitFor();
    const sample = status.locator('figure').filter({ hasText: sampleLabel });
    check('custom-preview-labeled-sample', await sample.getByText(confirmation, { exact: true }).isVisible());
    check('custom-preview-no-saved-message', await status.getByText(saved, { exact: true }).count() === 0);
    await preview.getByRole('button', { name: 'Back to form', exact: true }).click();
    await testSubmission.waitFor();
    check('back-to-form-retains-answers', await preview.getByRole('textbox', { name: /^Your name/ }).inputValue() === name);

    if (await view.isVisible()) await view.getByRole('button', { name: 'Edit', exact: true }).click();
    await confirmationInput.fill('');
    if (await view.isVisible()) await view.getByRole('button', { name: 'Preview', exact: true }).click();
    await testSubmission.click();
    await status.getByText(previewOnly, { exact: true }).waitFor();
    check('default-preview-single-outcome',
      await status.getByText(previewOnly, { exact: true }).count() === 1 &&
      await status.getByText(saved, { exact: true }).count() === 0 &&
      await status.getByText(sampleLabel, { exact: true }).count() === 0);
    check('preview-no-submission-requests', submissionRequests === 0);
    check('preview-response-count-unchanged', await responseCount() === initialCount);

    if (await view.isVisible()) await view.getByRole('button', { name: 'Edit', exact: true }).click();
    await confirmationInput.fill(confirmation);
    await page.getByRole('status', { name: 'Draft save status', exact: true })
      .getByText('All changes saved', { exact: true }).waitFor();

    await page.context().clearCookies();
    await page.goto(`/f/${formId}`);
    await page.getByRole('textbox', { name: /^Your name/ }).fill(name);
    await page.getByRole('radio', { name: '5', exact: true }).click();
    await page.getByRole('button', { name: 'Submit', exact: true }).click();
    const publicStatus = page.getByRole('status');
    await publicStatus.getByText(confirmation, { exact: true }).waitFor();
    check('public-confirmation-shows-real-copy',
      await publicStatus.getByRole('heading', { name: 'Thank you!', exact: true }).isVisible() &&
      await publicStatus.getByText(previewOnly, { exact: true }).count() === 0 &&
      await publicStatus.getByText(sampleLabel, { exact: true }).count() === 0);
    check('public-submission-stored-once', submissionRequests === 1 && await responseCount() === initialCount + 1);
    check('confirmation-requests-succeeded', networkErrors() === 0);
  });
}

async function checkRepublish(editor, check, id) {
  const formPath = `/api/forms/${id}`;
  const publicPath = `/api/public/forms/${id}`;
  async function read(path) {
    const result = await editor.request.get(path);
    if (!result.ok()) throw new Error(`Certification read returned ${result.status()}`);
    return result.json();
  }
  const visitor = await editor.context().newPage();
  visitor.setDefaultTimeout(10_000);
  async function fillResponse(name, question = 'Your name') {
    await visitor.goto(`/f/${id}`);
    await visitor.getByLabel(new RegExp(`^${question}`)).fill(name);
    await visitor.getByRole('radio', { name: '4', exact: true }).click();
  }
  const submit = visitor.getByRole('button', { name: 'Submit', exact: true });
  const thanks = visitor.getByRole('heading', { name: 'Thank you!', exact: true });
  const meal = visitor.getByLabel(/^Meal preferences/);
  await fillResponse('Fictional prior respondent');
  await submit.click();
  await thanks.waitFor();
  const [earlier] = await read(`${formPath}/responses`);
  const original = await read(publicPath);

  await editor.goto(`/forms/${id}`);
  const editorPane = editor.getByRole('region', { name: 'Form editor', exact: true });
  const republish = editor.getByRole('button', { name: 'Republish', exact: true });
  const review = editor.getByRole('alertdialog', { name: 'Review newly required questions', exact: true });
  const share = editor.getByRole('dialog', { name: 'Share your form', exact: true });
  const saved = editor.getByRole('status', { name: 'Draft save status', exact: true }).getByText('All changes saved', { exact: true });
  async function closeShare() {
    await share.getByRole('button', { name: 'Close', exact: true }).click();
    await share.waitFor({ state: 'hidden' });
  }
  await editorPane.getByRole('button', { name: 'Add block', exact: true }).click();
  await editor.getByRole('dialog', { name: 'Add a block', exact: true }).getByRole('button', { name: 'Long text', exact: true }).click();
  const added = editorPane.locator('.fold-question.is-selected');
  await added.getByLabel('Question', { exact: true }).fill('Meal preferences');
  const required = added.getByRole('switch', { name: 'Required question', exact: true });
  check('new-long-text-defaults-to-required', await required.isChecked());
  await saved.waitFor();
  await republish.click();
  check('new-required-review-shows-question', await review.getByText('Meal preferences', { exact: true }).isVisible());
  check('review-keeps-original-public-form', isDeepStrictEqual(await read(publicPath), original));
  await review.getByRole('button', { name: 'Back to editing', exact: true }).click();
  await review.waitFor({ state: 'hidden' });
  check('cancel-keeps-original-public-form', isDeepStrictEqual(await read(publicPath), original));
  await required.click();
  await saved.waitFor();
  await republish.click();
  await closeShare();
  await fillResponse('Fictional optional respondent');
  await meal.waitFor();
  await submit.click();
  await thanks.waitFor();
  check('optional-question-can-be-left-blank', await thanks.isVisible());

  await required.click();
  await saved.waitFor();
  await republish.click();
  check('optional-to-required-review-shows-question', await review.getByText('Meal preferences', { exact: true }).isVisible());
  await review.getByRole('button', { name: 'Confirm republish', exact: true }).click();
  await closeShare();
  await fillResponse('Fictional required respondent');
  await submit.click();
  check('required-question-blocks-blank-submit', (await meal.getAttribute('aria-invalid')) === 'true');
  await meal.fill('Vegetarian');
  await submit.click();
  await thanks.waitFor();
  check('required-question-accepts-answer', await thanks.isVisible());

  await editorPane.locator('#question').fill('Registrant name');
  await saved.waitFor();
  await republish.click();
  await closeShare();
  await visitor.reload();
  await visitor.getByLabel(/^Registrant name/).waitFor();
  check('wording-only-change-skips-review', await visitor.getByLabel(/^Registrant name/).isVisible());
  check('earlier-response-and-schema-preserved',
    isDeepStrictEqual(await read(`${formPath}/responses/${earlier.id}`), earlier));
  await visitor.close();
}

async function checkCsvDownloads(page, check, { formId, first, second, arrival }) {
  await page.goto(`/forms/${formId}/responses`, { waitUntil: 'load' });
  const exportButton = page.getByRole('button', { name: 'Export CSV', exact: true });
  async function downloadRows() {
    const [download] = await Promise.all([page.waitForEvent('download'), exportButton.click()]);
    return (await readFile(await download.path(), 'utf8')).trimEnd().split('\r\n');
  }
  const [fullHeader, ...fullRows] = await downloadRows();
  await page.getByRole('checkbox', { name: 'Readable CSV headings' }).check();
  const [readableHeader, ...readableRows] = await downloadRows();

  const metadata = '\ufeff"Response ID","Submitted (UTC)","Form title"';
  // Response ordering can tie on timestamp, so use the historical label present in the first column.
  const renamedFirst = fullHeader.startsWith(`${metadata},"Guest name [${first}]"`);
  const fullLabels = [`Name [${first}]`, `Name [${second}]`, `Arrival [${arrival}]`, `Guest name [${first}]`];
  const readableLabels = ['Name (1)', 'Name (2)', 'Arrival', 'Guest name'];
  const header = labels => metadata + ',' + (renamedFirst ? [labels[3], ...labels.slice(1, 3), labels[0]] : labels)
    .map(label => `"${label}"`).join(',');
  check('csv-full-id-headings', fullHeader === header(fullLabels));
  check('csv-readable-headings', readableHeader === header(readableLabels));
  check('csv-historical-answers',
    readableRows.length === 2 &&
    readableRows.some(row => row.endsWith(renamedFirst ? ',"","Sam","Noon","Pat"' : ',"Pat","Sam","Noon",""')) &&
    readableRows.some(row => row.endsWith(renamedFirst
      ? `,"'+1 ""quoted""","Jo","Evening",""` : `,"","Jo","Evening","'+1 ""quoted"""`)) &&
    [...readableRows].sort().join('\n') === [...fullRows].sort().join('\n'));
}
