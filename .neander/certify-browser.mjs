import { isDeepStrictEqual } from 'node:util';
import { verifyBrowser } from '/certification-browser/probe.mjs';

export async function checkDashboard(origin, cookie, title, id) {
  await verifyBrowser({ origin, cookie, scenario: 'fold-dashboard' }, async (page, check, networkErrors) => {
    const response = await page.goto('/', { waitUntil: 'load' });
    check('dashboard-navigation', response?.ok() ?? false);
    const fixture = page.getByRole('heading', { name: title, exact: true });
    await fixture.waitFor();
    check('saved-form-visible', await fixture.isVisible());
    const dashboard = page.getByRole('button', { name: 'New form', exact: true });
    check('dashboard-actions-visible', await dashboard.isVisible());
    check('dashboard-requests-succeeded', networkErrors() === 0);
    await checkRepublish(page, check, id);
    check('republish-requests-succeeded', networkErrors() === 0);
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
