import { verifyBrowser } from '/certification-browser/probe.mjs';

export async function checkBuilder(origin, cookie, { title, lodging, nights }) {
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
    await min.fill('1');
    await card.getByLabel('Maximum', { exact: true }).fill('7');
    await numberLimits.press('Enter');
    check('collapsed-number-limits-show-configured-bounds',
      !await min.isVisible() && await numberLimits.getByText('Minimum 1, Maximum 7', { exact: true }).isVisible());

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
    await nightsInput.fill('0');
    await submit.click();
    check('minimum-rejects-zero',
      await preview.getByText('Number is outside the allowed range for Nights.', { exact: true }).isVisible());
    await nightsInput.fill('1');
    await preview.getByRole('spinbutton', { name: /^Adjustment/ }).fill('-1');
    await submit.click();
    check('minimum-and-negative-unbounded-answer-accepted',
      await preview.getByRole('heading', { name: 'Thank you!', exact: true }).isVisible());
    await page.getByRole('status', { name: 'Draft save status', exact: true })
      .getByText('All changes saved', { exact: true }).waitFor();
    check('builder-requests-succeeded', networkErrors() === 0);
  });
}
