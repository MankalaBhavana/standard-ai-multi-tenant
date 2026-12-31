// Billing: advances, refund request/approval, and negative validation.
const { test, expect, stack, users, signedIn, newPatient, apiSession } = require('./fixtures');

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
    await page.waitForTimeout(1500);
    await expect(page.getByRole('button', { name: 'Refund requests (0)' })).toBeVisible();
  });

  test('refunds: a refund is requested, approved and paid out', async ({ page }) => {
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
    const approved = page.waitForResponse((r) => r.url().endsWith('/approve') && r.request().method() === 'POST');
    await page.getByRole('button', { name: /Approve/ }).first().click();
    expect((await approved).status()).toBe(200);
    await page.getByRole('button', { name: /Disburse \/ Pay/ }).click();
    const paid = page.waitForResponse((r) => r.url().endsWith('/pay') && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Confirm & Disburse' }).click();
    expect((await paid).status()).toBe(200);
    await expect(page.getByText('Disbursed', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /Disburse \/ Pay/ })).toHaveCount(0);
  });

  test('billing overview and day close render without errors', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/billing-overview');
    await expect(page.locator('main')).toBeVisible();
    await page.goto('/billing-reports-day-close');
    await expect(page.locator('main')).toBeVisible();
  });

  test('pharmacy OP return: processes a return and issues a credit note', async ({ page }) => {
    const api = await apiSession(users.admin);
    const sold = await api.post('/api/pharmacy/dispense', { data: { patient_id: patient.uhid, billing_type: 'CASH_OPD', payment_mode: 'cash',
      idempotency_key: `return-${patient.uhid}`, items: [{ medicine_name: stack.medicine, quantity: 1, unit_price: 2.35 }] } });
    expect(sold.status(), 'sale to return').toBe(200);
    await api.dispose();

    await signedIn(page, users.admin);
    await page.goto('/pharmacy-op-dispense');
    await page.getByRole('button', { name: /OP Returns \/ Refunds/i }).click();
    await page.getByPlaceholder(/Invoice No, UHID, patient name or mobile/i).fill(patient.uhid);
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

  test('payments: the amount comes from the bill and paying it clears the balance', async ({ page }) => {
    const api = await apiSession(users.admin);
    const made = await api.post('/api/billing/invoices', { data: { module: 'OP', patient_id: patient.uhid, total_amount: 300.5, subtotal: 300.5 } });
    expect(made.status(), 'bill to pay').toBe(200);
    const { invoice_no: invoiceNo } = await made.json();
    await api.dispose();

    await signedIn(page, users.admin);
    await page.goto('/billing-patient-bills');
    await page.getByPlaceholder('Name, UHID or bill number').fill(patient.uhid);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByText(invoiceNo, { exact: true })).toBeVisible();
    // The amount is calculated from the selected bills, so it cannot be over- or under-typed.
    const amount = page.getByPlaceholder('Amount');
    await expect(amount).toHaveValue('300.5');
    await expect(amount).not.toBeEditable();
    await page.locator('select').filter({ has: page.locator('option', { hasText: 'Select payment mode' }) }).selectOption({ index: 1 });
    const done = page.waitForResponse((r) => /collect-multi|\/payments$/.test(r.url()) && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Record payment & print receipt' }).click();
    expect((await done).status()).toBe(200);
    await expect(amount).toHaveValue(/^(0(\.00)?)?$/);
  });
});
