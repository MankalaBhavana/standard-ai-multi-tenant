// A lab test from order to released report.
const { test, expect, users, signedIn, newPatient, apiSession } = require('./fixtures');

const TEST_NAME = 'Haemoglobin (Hb)';

test.describe.serial('laboratory: order, sample, result, approval, release', () => {
  let patient;
  const analyzer = `Analyzer ${Date.now()}`;
  const reviewer = `labrev_${Date.now()}`;
  test.beforeAll(async () => {
    patient = await newPatient('Lara');
    const api = await apiSession(users.admin);
    const res = await api.post('/api/diag/equipment', { data: { asset_id: analyzer, name: analyzer } });
    expect(res.status(), 'analyzer record').toBe(200);
    const revRes = await api.post('/api/employees', {
      data: {
        username: reviewer, password: require('./fixtures').stack.password, full_name: 'Dr. Reviewer',
        user_type: 'admin', job_role: 'Pathologist', module_access: ['dashboard', 'patients', 'lab-diagnostics'],
      },
    });
    expect(revRes.status(), 'lab reviewer account').toBe(200);
    await api.dispose();
  });

  test('orders: an invoice cannot be raised with nothing selected', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/diag-orders-billing');
    await page.getByRole('button', { name: 'Generate Invoice' }).click();
    await expect(page.getByText(/(select|add|choose|search).*(patient|test|service)/i).last()).toBeVisible();
  });

  test('orders: bills a test for a registered patient', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/diag-orders-billing');
    await page.getByPlaceholder('Enter UHID or Patient Name').fill(patient.uhid);
    await page.getByRole('button', { name: 'Search', exact: true }).first().click();
    await page.locator('select').filter({ has: page.locator('option', { hasText: 'referred from outside' }) }).selectOption({ label: 'No visit here: referred from outside' });
    await page.getByPlaceholder('Clinic or doctor').fill('City Clinic');
    await page.getByPlaceholder('Search test name or code').fill(TEST_NAME);
    await page.getByRole('button', { name: '+ Add' }).first().click();
    const saved = page.waitForResponse((r) => r.url().includes('/api/diag/orders') && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Generate Invoice' }).click();
    expect((await saved).status()).toBe(200);
    await page.waitForTimeout(1500);
  });

  const openSample = async (page) => {
    await signedIn(page, users.admin);
    await page.goto('/diag-laboratory');
    await page.getByPlaceholder('Search patient, UHID or specimen').fill(patient.uhid);
    await page.locator('main').getByText(patient.name).filter({ visible: true }).first().click();
  };

  test('sample: identity must be confirmed, then it is collected', async ({ page }) => {
    await openSample(page);
    await page.getByRole('button', { name: 'Confirm collection' }).click();
    await page.waitForTimeout(1000);
    await expect(page.getByRole('button', { name: 'Confirm collection' }), 'still waiting for collection').toBeVisible();
    await page.getByLabel(/identity verified/i).check();
    const saved = page.waitForResponse((r) => /collect/.test(r.url()) && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Confirm collection' }).click();
    expect((await saved).status()).toBe(200);
    await expect(page.getByRole('button', { name: /^Collected \(\d+\)/ })).not.toHaveText('Collected (0)');
  });

  const stage = (page, name) => page.getByRole('button', { name: new RegExp(`^${name} \\(\\d+\\)`) });

  test('sample: the laboratory accepts it', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/diag-laboratory');
    await stage(page, 'Collected').click();
    await page.getByPlaceholder('Search patient, UHID or specimen').fill(patient.uhid);
    await page.locator('main').getByText(patient.name).filter({ visible: true }).first().click();
    await page.getByPlaceholder('Good / hemolyzed / clotted...').fill('Good');
    await page.locator('main select').last().selectOption({ index: 0 });
    const saved = page.waitForResponse((r) => /receive|receipt/.test(r.url()) && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Confirm receipt' }).click();
    expect((await saved).status()).toBe(200);
  });

  test('results: a value outside the reference range is flagged and finalised', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/diag-laboratory');
    await stage(page, 'In lab').click();
    await page.getByPlaceholder('Search patient, UHID or specimen').fill(patient.uhid);
    await page.locator('main').getByText(patient.name).filter({ visible: true }).first().click();
    const row = page.getByRole('row', { name: /^Haemoglobin/ });
    await row.getByRole('textbox').fill('8.2');
    await expect(row).toContainText(/low|\bL\b/i);
    // an analyzer is required before results can be finalised
    await page.getByRole('button', { name: 'Finalize results' }).click();
    await expect(page.getByText(/select the equipment/i)).toBeVisible();
    const equipment = page.locator('main select').filter({ has: page.locator('option', { hasText: analyzer }) });
    await equipment.selectOption({ label: await equipment.locator('option', { hasText: analyzer }).innerText() });
    const saved = page.waitForResponse((r) => r.url().includes('/results') && r.request().method() !== 'GET');
    await page.getByRole('button', { name: 'Finalize results' }).click();
    expect((await saved).status()).toBe(200);
  });

  test('approval: another reviewer authorizes and releases the report', async ({ page, browser }) => {
    // Submitter checks Reports & Approval: submit from Drafts if it landed there first.
    await signedIn(page, users.admin);
    await page.goto('/diag-reports-approval');
    await page.getByRole('button', { name: 'Drafts', exact: true }).click();
    await page.waitForTimeout(800);
    const inDrafts = page.locator('main').getByText(patient.name).filter({ visible: true }).first();
    if (await inDrafts.isVisible().catch(() => false)) {
      await inDrafts.click();
      await expect(page.getByText('8.2').first()).toBeVisible();
      const subRes = page.waitForResponse((r) => /\/submit$/.test(r.url()) && r.request().method() === 'POST');
      await page.getByRole('button', { name: 'Submit for review' }).click();
      expect((await subRes).status()).toBe(200);
    } else {
      await page.getByRole('button', { name: 'For review', exact: true }).click();
      await page.locator('main').getByText(patient.name).filter({ visible: true }).first().click();
      await expect(page.getByText('8.2').first()).toBeVisible();
    }

    // Reviewer uses a fresh session to authorize & release the report
    const revCtx = await browser.newContext();
    const revPage = await revCtx.newPage();
    try {
      await signedIn(revPage, reviewer);
      await revPage.goto('/diag-reports-approval');
      await revPage.getByRole('button', { name: 'For review', exact: true }).click();
      await revPage.locator('main').getByText(patient.name).filter({ visible: true }).first().click();
      const authRes = revPage.waitForResponse((r) => /\/authorize$/.test(r.url()) && r.request().method() === 'POST');
      await revPage.getByRole('button', { name: 'Authorize & release' }).click();
      expect((await authRes).status()).toBe(200);

      // Report appears under Released and in Reports History
      await revPage.getByRole('button', { name: 'Released', exact: true }).click();
      await expect(revPage.locator('main').getByText(patient.name).first()).toBeVisible();
      await revPage.goto('/diag-reports-history');
      await expect(revPage.locator('main').getByText(patient.name).first()).toBeVisible();
    } finally {
      await revCtx.close();
    }
  });
});
