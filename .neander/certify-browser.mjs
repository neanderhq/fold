import { readFile } from 'node:fs/promises';
import { verifyBrowser } from '/certification-browser/probe.mjs';

export async function checkResponsesExport(origin, cookie, { title, formId, questionId, otherQuestionId }) {
  await verifyBrowser({ origin, cookie, scenario: 'fold-dashboard-and-responses' }, async (page, check, networkErrors) => {
    const response = await page.goto('/', { waitUntil: 'load' });
    check('dashboard-navigation', response?.ok() ?? false);
    const fixture = page.getByRole('heading', { name: title, exact: true });
    await fixture.waitFor();
    check('saved-form-visible', await fixture.isVisible());
    const dashboard = page.getByRole('button', { name: 'New form', exact: true });
    check('dashboard-actions-visible', await dashboard.isVisible());
    check('dashboard-requests-succeeded', networkErrors() === 0);

    const responses = await page.goto(`/forms/${formId}/responses`, { waitUntil: 'load' });
    check('responses-navigation', responses?.ok() ?? false);
    await page.getByRole('region', { name: 'Response list' }).getByText('2 responses', { exact: true }).waitFor();
    const exportButton = page.getByRole('button', { name: 'Export CSV', exact: true });
    const guidance = page.getByText('Renamed questions can appear in multiple CSV columns.', { exact: false });
    check('csv-guidance-visible', await guidance.isVisible());
    const description = await exportButton.evaluate(button => {
      const id = button.getAttribute('aria-describedby');
      return id && document.getElementById(id)?.textContent;
    });
    check('csv-guidance-describes-export', Boolean(
      description?.includes('Renamed questions can appear in multiple CSV columns.') &&
      description.includes('Matching IDs in brackets identify the same question.') &&
      description.includes('If a cell is blank, check the column with the wording shown when that response was submitted.')
    ));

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
  });
}
