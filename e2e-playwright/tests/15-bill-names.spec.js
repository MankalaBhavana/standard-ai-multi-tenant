// A patient's bill list says what each bill is for, not only its number.
const { test, expect, stack, users, signedIn, apiSession, newPatient } = require('./fixtures');

test('patient bills show the service or medicine name with the invoice number', async ({ page }) => {
  const patient = await newPatient('Billname');
  const medicine = `Billmed ${String(Date.now()).slice(-6)}`;
  const api = await apiSession(users.admin);
  expect((await api.post('/api/billing/invoices', { data: { module: 'OP', patient_id: patient.uhid, total_amount: 300, subtotal: 300 } })).status(), 'OP bill').toBe(200);
  expect((await api.post('/api/pharmacy/stock', { data: { medicine_name: medicine, batch_no: 'N1', expiry_date: '2029-01-31', qty_available: 10, quantity: 10, unit_price: 5, stock_source: 'CASH' } })).status(), 'stock').toBe(200);
  const batch = (await (await api.get('/api/pharmacy/stock')).json()).batches.find((b) => b.medicine_name === medicine);
  const sold = await api.post('/api/pharmacy/dispense', { data: { patient_id: patient.uhid, billing_type: 'CASH_OPD', payment_mode: 'cash',
    items: [{ pharmacy_inventory_id: batch.id, medicine_name: medicine, quantity: 2, unit_price: 5 }] } });
  expect(sold.status(), 'sale').toBe(200);
  await api.dispose();

  await signedIn(page, users.admin, stack.codeA);
  await page.setViewportSize({ width: 1440, height: 800 });
  await page.goto('/billing-patient-bills');
  await page.getByPlaceholder(/UHID|patient|search/i).first().fill(patient.uhid);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const op = page.getByRole('row').filter({ hasText: 'OP Service' });
  await expect(op.first()).toContainText(/INV-/);
  await expect(page.getByRole('row').filter({ hasText: medicine }).first()).toContainText(/INV-/);
  await page.mouse.wheel(0, 250);
  await page.screenshot({ path: 'output/bill-names.png' });
  // scrolled, the bell moves away with the page instead of sitting on the Search button, unless an emergency keeps it in view
  const bell = page.getByRole('button', { name: /^Notifications \(/ });
  await expect(bell).toHaveClass(/has-items/);
  if (/urgent/.test(await bell.getAttribute('class'))) await expect(bell).toBeInViewport();
  else await expect(bell).not.toBeInViewport();
});
