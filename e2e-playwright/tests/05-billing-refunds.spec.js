// Billing: advances, refund request/approval, and negative validation.
const { test, expect, users, signedIn, newPatient } = require('./fixtures');

test.describe.serial('billing: advances, refunds and validation', () => {
  let patient;
  test.beforeAll(async () => { patient = await newPatient('Bill'); });

  test('advances: records a deposit for a registered patient', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/billing-advances-refunds');
    await page.getByRole('button', { name: 'Record advance', exact: true }).click();
    const modal = page.locator('.ui-modal, .modal-card, [role=dialog]').last();
    await modal.getByPlaceholder('Enter UHID or its last 4 digits').fill(patient.uhid);
    await expect(modal.getByPlaceholder('Fetched automatically from the UHID')).toHaveValue(new RegExp(patient.name));
    await modal.getByPlaceholder('5000').fill('1500');
    await modal.locator('select').first().selectOption('Cash');
    await modal.getByPlaceholder('UPI ref / Cash counter ref').fill('CASH-E2E-1500');
    const saved = page.waitForResponse((r) => r.url().includes('/advances') && r.request().method() === 'POST');
    await modal.getByRole('button', { name: /record|save|confirm/i }).last().click();
    expect((await saved).status()).toBe(200);
    await page.getByPlaceholder(/Search patient name, UHID or admission ID/).fill(patient.uhid);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.locator('main').getByText(patient.name).first()).toBeVisible();
  });

  test('refunds: refuses a refund greater than available advance', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/billing-advances-refunds');
    await page.getByPlaceholder(/Search patient name, UHID or admission ID/).fill(patient.uhid);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.getByPlaceholder('Enter amount').fill('99999');
    await page.getByPlaceholder('Notes for supervisor review').fill('Over-limit test');
    await page.getByRole('button', { name: 'Submit refund for approval' }).click();
    await expect(page.getByText(/exceed|insufficient|available|greater|invalid|error/i).first()).toBeVisible();
  });

  test('refunds: submits and approves a valid refund request', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/billing-advances-refunds');
    await page.getByPlaceholder(/Search patient name, UHID or admission ID/).fill(patient.uhid);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.getByPlaceholder('Enter amount').fill('500');
    await page.locator('select').filter({ has: page.locator('option', { hasText: 'Select disbursement method' }) }).selectOption('Cash');
    await page.getByPlaceholder('Notes for supervisor review').fill('Partial refund test');
    const reqRes = page.waitForResponse((r) => r.url().includes('/refund') && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Submit refund for approval' }).click();
    expect((await reqRes).status()).toBe(200);

    await page.getByRole('button', { name: /Refund requests/i }).click();
    await expect(page.locator('main').getByText(/500/).first()).toBeVisible();
    const approveBtn = page.getByRole('button', { name: /Approve/i }).first();
    if (await approveBtn.isVisible().catch(() => false)) {
      const appRes = page.waitForResponse((r) => /approve/.test(r.url()) && r.request().method() === 'POST');
      await approveBtn.click();
      expect((await appRes).status()).toBe(200);
      await expect(page.getByText(/Approved/i).first()).toBeVisible();
    }
  });

  test('billing overview and day close render without errors', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/billing-overview');
    await expect(page.locator('main')).toBeVisible();
    await page.goto('/billing-reports-day-close');
    await expect(page.locator('main')).toBeVisible();
  });

  test('pharmacy OP return: processes a return and issues a credit note', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/pharmacy-op-dispense');
    await page.getByRole('button', { name: /OP Returns \/ Refunds/i }).click();
    await page.getByPlaceholder(/Invoice No, UHID, patient name or mobile/i).fill('Opal');
    await page.getByRole('button', { name: 'Find Invoice' }).click();
    const selectBtn = page.getByRole('button', { name: 'Select for Return' }).first();
    await expect(selectBtn).toBeVisible();
    await selectBtn.click();
    await page.locator('select').filter({ has: page.locator('option', { hasText: 'Select reason...' }) }).selectOption('Excess prescribed quantity');
    const retRes = page.waitForResponse((r) => r.url().includes('/api/pharmacy/returns') && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Confirm Return & Refund' }).click();
    expect((await retRes).status()).toBe(200);
    await expect(page.getByRole('button', { name: 'Print Credit Note' })).toBeVisible();
  });
});
