import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { verifyBrowser } from '/certification-browser/probe.mjs';

export async function checkBuilder(origin, cookie, { title, lodging, nights, republishFormId, csvFixture, historicalFixture }) {
  await verifyBrowser({ origin, cookie, scenario: 'fold-builder' }, async (page, check, networkErrors) => {
    const response = await page.goto('/', { waitUntil: 'load' });
    check('dashboard-navigation', response?.ok() ?? false);
    const fixture = page.getByRole('link', { name: title, exact: true });
    await fixture.waitFor();
    check('saved-form-visible', await fixture.isVisible());
    const dashboard = page.getByRole('button', { name: 'New form', exact: true });
    check('dashboard-actions-visible', await dashboard.isVisible());
    check('dashboard-requests-succeeded', networkErrors() === 0);

    await fixture.click();
    await page.waitForURL(/\/forms\/[^/]+$/);
    await checkQuestionCards(page, check, { lodging, nights });
    check('builder-requests-succeeded', networkErrors() === 0);
    await checkCsvDownloads(page, check, csvFixture);
    check('csv-requests-succeeded', networkErrors() === 0);

    const { formId } = historicalFixture;
    const responses = await page.goto(`/forms/${formId}/responses`, { waitUntil: 'load' });
    check('responses-navigation', responses?.ok() ?? false);
    await page.getByText('2 responses', { exact: true }).waitFor();
    check('both-historical-responses-visible', await page.locator('.fold-row-open').count() === 2);
    // One column per question under its present name, whatever it was called when someone answered.
    const [header, ...rows] = (await exportCsv(page, check, 2, 'historical')).map(line => line.split(','));
    check('csv-renamed-question-has-one-column',
      isDeepStrictEqual(header, ['\ufeff"Sent"', '"Number of guests"', '"Number of guests (2)"', '"Response ID"']));
    check('csv-historical-answers-under-present-name', rows.length === 2 &&
      rows.some(row => row[1] === '"2"' && row[2] === '""') &&
      rows.some(row => row[1] === '"3"' && row[2] === '"4"'));
    check('csv-same-wording-keeps-questions-apart', new Set(header).size === header.length);
    check('responses-requests-succeeded', networkErrors() === 0);
    await checkRepublish(page, check, republishFormId);
    check('republish-requests-succeeded', networkErrors() === 0);
  });
}

async function checkQuestionCards(page, check, { lodging, nights }) {
  const card = page.locator(`[data-block-id="${nights.id}"]`);
  const cardSettings = card.getByRole('button', { name: 'Settings for question 2', exact: true });
  await cardSettings.waitFor();
  const visibility = card.getByRole('button', { name: /^When to show it/ });
  const numberLimits = card.getByRole('button', { name: /^Limits/ });
  const focused = locator => locator.evaluate(el => el === document.activeElement);
  const toggle = async (disclosure, open) => {
    await disclosure.press('Enter');
    await card.locator(`button[aria-expanded="${open}"]`).and(disclosure).waitFor();
  };
  const choose = async (label, option) => {
    await card.getByRole('combobox', { name: label, exact: true }).click();
    await page.getByRole('option', { name: option, exact: true }).click();
  };
  check('eligible-settings-visible-on-collapsed-card',
    await cardSettings.getAttribute('aria-expanded') === 'false' &&
    await visibility.isVisible() && await numberLimits.isVisible());
  check('first-choice-has-no-inapplicable-settings',
    await page.locator(`[data-block-id="${lodging.id}"] .fold-question-constraints`).count() === 0);

  await cardSettings.press('Tab');
  check('visibility-is-keyboard-focusable', await focused(visibility));
  await toggle(visibility, true);
  await choose('Show this question', 'Depending on “Need lodging?”');
  await choose('When the answer is', 'Yes');
  await toggle(visibility, false);
  check('collapsed-visibility-shows-condition',
    await visibility.getByText('When “Need lodging?” is “Yes”', { exact: true }).isVisible());

  await page.keyboard.press('Tab');
  check('number-limits-are-keyboard-focusable', await focused(numberLimits));
  await toggle(numberLimits, true);
  const min = card.getByLabel('Smallest number', { exact: true });
  const max = card.getByLabel('Largest number', { exact: true });
  await min.fill('1');
  await max.fill('7');
  await toggle(numberLimits, false);
  check('collapsed-number-limits-show-configured-bounds',
    await numberLimits.getByText('from 1 up to 7', { exact: true }).isVisible());
  await toggle(numberLimits, true);
  await max.fill('');
  check('maximum-cleared', await max.inputValue() === '');
  await toggle(numberLimits, false);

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
  const republish = editor.getByRole('button', { name: 'Publish changes', exact: true });
  const review = editor.getByRole('alertdialog', { name: 'Review newly required questions', exact: true });
  // The badge reads "Unpublished changes" until everyone sees the draft.
  const live = () => editor.getByText('Published', { exact: true }).waitFor();
  const saved = editor.getByRole('status', { name: 'Draft save status', exact: true }).getByText('All changes saved', { exact: true });
  await editorPane.getByRole('button', { name: 'Add question', exact: true }).click();
  await editor.getByRole('dialog', { name: 'Add a question', exact: true }).getByRole('button', { name: 'Long text', exact: true }).click();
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
  await live();
  await fillResponse('Fictional optional respondent');
  await meal.waitFor();
  await submit.click();
  await confirmationHeading.waitFor();
  check('optional-question-can-be-left-blank', await confirmationHeading.isVisible());

  await required.click();
  await saved.waitFor();
  await republish.click();
  check('optional-to-required-review-shows-question', await review.getByText('Meal preferences', { exact: true }).isVisible());
  await review.getByRole('button', { name: 'Publish changes', exact: true }).click();
  await live();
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
  await live();
  await visitor.reload();
  await visitor.getByLabel(/^Registrant name/).waitFor();
  check('wording-only-change-skips-review', await visitor.getByLabel(/^Registrant name/).isVisible());
  check('earlier-response-and-schema-preserved',
    isDeepStrictEqual(await read(`${formPath}/responses/${earlier.id}`), earlier));
  await visitor.close();
}

async function exportCsv(page, check, count, name) {
  await page.getByRole('button', { name: 'Export CSV', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export responses', exact: true });
  check(`csv-${name}-guidance-visible`, await dialog.getByText('a column for each question', { exact: false }).isVisible());
  const [download] = await Promise.all([
    page.waitForEvent('download'), dialog.getByRole('button', { name: `Export ${count}`, exact: true }).click(),
  ]);
  await dialog.waitFor({ state: 'hidden' });
  // The fixtures contain no line breaks.
  return (await readFile(await download.path(), 'utf8')).trimEnd().split('\r\n');
}

async function checkCsvDownloads(page, check, { formId }) {
  await page.goto(`/forms/${formId}/responses`, { waitUntil: 'load' });
  await page.getByText('2 responses', { exact: true }).waitFor();
  const [header, ...rows] = await exportCsv(page, check, 2, 'renamed');
  check('csv-readable-headings', header === '\ufeff"Sent","Guest name","Name","Arrival","Response ID"');
  check('csv-earlier-and-later-answers', rows.length === 2 &&
    rows.some(row => row.includes(',"Pat","Sam","Noon",')) &&
    // A spreadsheet must not read an answer as a formula.
    rows.some(row => row.includes(`,"'+1 ""quoted""","Jo","Evening",`)));
}
