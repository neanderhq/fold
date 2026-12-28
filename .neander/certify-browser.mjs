import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { verifyBrowser } from '/certification-browser/probe.mjs';

export async function checkBuilder(origin, cookie, { title, lodging, nights, republishFormId, csvFixture, historicalFixture }) {
  await verifyBrowser({ origin, cookie, scenario: 'fold-builder' }, async (page, check, networkErrors) => {
    const response = await page.goto('/', { waitUntil: 'load' });
    check('dashboard-navigation', response?.ok() ?? false);
    const fixture = page.getByRole('heading', { name: title, exact: true });
    await fixture.waitFor();
    check('saved-form-visible', await fixture.isVisible());
    const dashboard = page.getByRole('button', { name: 'New form', exact: true });
    check('dashboard-actions-visible', await dashboard.isVisible());
    check('dashboard-requests-succeeded', networkErrors() === 0);

    await fixture.click();
    await checkQuestionCards(page, check, { lodging, nights });
    check('builder-requests-succeeded', networkErrors() === 0);
    await checkCsvDownloads(page, check, csvFixture);
    check('csv-requests-succeeded', networkErrors() === 0);

    const { formId, questionId, otherQuestionId } = historicalFixture;
    const responses = await page.goto(`/forms/${formId}/responses`, { waitUntil: 'load' });
    check('responses-navigation', responses?.ok() ?? false);
    const rowsShown = page.getByRole('region', { name: 'Response list' }).locator('button[aria-pressed]');
    await rowsShown.nth(1).waitFor();
    check('both-historical-responses-visible', await rowsShown.count() === 2);
    const exportButton = page.getByRole('button', { name: 'Export CSV', exact: true });
    const helpIds = (await exportButton.getAttribute('aria-describedby') ?? '').trim().split(/\s+/).filter(Boolean);
    const guidance = [];
    for (const id of helpIds) {
      const help = page.locator(`[id=${JSON.stringify(id)}]`);
      if (await help.isVisible()) guidance.push(await help.innerText());
    }
    const description = guidance.join(' ').replace(/\s+/g, ' ');
    check('csv-guidance-visible', guidance.length > 0);
    check('csv-guidance-describes-export',
      description.includes('Renamed questions can appear in multiple CSV columns.') &&
      description.includes('With the default headings, matching IDs in brackets identify the same question.') &&
      description.includes('If a cell is blank, check the column with the wording shown when that response was submitted.'));

    const [download] = await Promise.all([page.waitForEvent('download'), exportButton.click()]);
    const csv = await readFile(await download.path(), 'utf8');
    // All fields in this fixture are quoted and contain no commas or newlines.
    const [header, ...rows] = csv.trim().split('\r\n').map(line => line.split(','));
    const original = header.indexOf(`"Guest count [${questionId}]"`);
    const renamed = header.indexOf(`"Number of guests [${questionId}]"`);
    const separate = header.indexOf(`"Number of guests [${otherQuestionId}]"`);
    check('csv-historical-headings-share-question-id', original >= 0 && renamed >= 0);
    check('csv-historical-answers-in-original-columns', rows.length === 2 &&
      rows.some(row => row[original] === '"2"' && row[renamed] === '""' && row[separate] === '""') &&
      rows.some(row => row[original] === '""' && row[renamed] === '"3"' && row[separate] === '"4"'));
    check('csv-identical-label-keeps-separate-question-id', separate >= 0);
    check('responses-requests-succeeded', networkErrors() === 0);
    await checkRepublish(page, check, republishFormId);
    check('republish-requests-succeeded', networkErrors() === 0);
  });
}

async function checkQuestionCards(page, check, { lodging, nights }) {
  const card = page.locator(`[data-block-id="${nights.id}"]`);
  const cardSettings = card.getByRole('button', { name: 'Settings for block 2', exact: true });
  await cardSettings.waitFor();
  const visibility = card.locator('summary').filter({ hasText: /^Visibility/ });
  const numberLimits = card.locator('summary').filter({ hasText: /^Number limits/ });
  check('eligible-settings-visible-on-collapsed-card',
    await cardSettings.getAttribute('aria-expanded') === 'false' &&
    await visibility.isVisible() && await numberLimits.isVisible());
  check('first-choice-has-no-inapplicable-settings',
    await page.locator(`[data-block-id="${lodging.id}"] .fold-question-constraints`).count() === 0);

  await cardSettings.press('Tab');
  check('visibility-is-keyboard-focusable', await visibility.evaluate(el => el === document.activeElement));
  await page.keyboard.press('Enter');
  const controller = card.getByLabel('Show this question when', { exact: true });
  await controller.selectOption(lodging.id);
  await card.getByLabel('Answer is', { exact: true }).selectOption('Yes');
  await visibility.press('Enter');
  check('collapsed-visibility-shows-condition',
    !await controller.isVisible() && await visibility.getByText('When “Need lodging?” is “Yes”', { exact: true }).isVisible());

  await page.keyboard.press('Tab');
  check('number-limits-are-keyboard-focusable', await numberLimits.evaluate(el => el === document.activeElement));
  await page.keyboard.press('Enter');
  const min = card.getByLabel('Minimum', { exact: true });
  const max = card.getByLabel('Maximum', { exact: true });
  await min.fill('1');
  await max.fill('7');
  await numberLimits.press('Enter');
  check('collapsed-number-limits-show-configured-bounds',
    !await min.isVisible() && await numberLimits.getByText('Minimum 1, Maximum 7', { exact: true }).isVisible());
  await numberLimits.press('Enter');
  await max.fill('');
  check('maximum-cleared', await max.inputValue() === '');
  await numberLimits.press('Enter');

  const mobilePreview = page.getByRole('group', { name: 'Builder view', exact: true })
    .getByRole('button', { name: 'Preview', exact: true });
  if (await mobilePreview.isVisible()) await mobilePreview.click();
  const preview = page.getByRole('region', { name: 'Draft preview', exact: true });
  const nightsInput = preview.getByRole('spinbutton', { name: /^Nights/ });
  const yes = preview.getByRole('radio', { name: 'Yes', exact: true });
  const no = preview.getByRole('radio', { name: 'No', exact: true });
  check('nights-hidden-before-choice', !await nightsInput.isVisible());
  await yes.click();
  check('yes-shows-nights', await nightsInput.isVisible());
  await no.click();
  check('no-hides-nights', !await nightsInput.isVisible());
  await yes.click();
  const submit = preview.getByRole('button', { name: 'Test submission', exact: true });
  const adjustment = preview.getByRole('spinbutton', { name: /^Adjustment/ });
  check('only-minimum-set-in-preview',
    await nightsInput.getAttribute('min') === '1' && await nightsInput.getAttribute('max') === null);
  check('adjustment-required-and-unbounded',
    await adjustment.getAttribute('required') !== null &&
    await adjustment.getAttribute('min') === null && await adjustment.getAttribute('max') === null);
  await adjustment.fill('-1');
  await nightsInput.fill('0');
  await submit.click();
  check('minimum-rejects-zero',
    await nightsInput.getAttribute('aria-invalid') === 'true' &&
    await nightsInput.evaluate(input => input.validity.rangeUnderflow) &&
    await preview.getByRole('alert').isVisible());
  await nightsInput.fill('1');
  check('negative-adjustment-retained', await adjustment.inputValue() === '-1');
  await submit.click();
  check('minimum-and-negative-unbounded-answer-accepted',
    await preview.getByRole('status').getByRole('heading').isVisible() &&
    await submit.count() === 0);
  await page.getByRole('status', { name: 'Draft save status', exact: true })
    .getByText('All changes saved', { exact: true }).waitFor();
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
  const confirmationHeading = visitor.getByRole('status').getByRole('heading');
  const meal = visitor.getByLabel(/^Meal preferences/);
  await fillResponse('Fictional prior respondent');
  await submit.click();
  await confirmationHeading.waitFor();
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
  await confirmationHeading.waitFor();
  check('optional-question-can-be-left-blank', await confirmationHeading.isVisible());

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
  await confirmationHeading.waitFor();
  check('required-question-accepts-answer', await confirmationHeading.isVisible());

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
