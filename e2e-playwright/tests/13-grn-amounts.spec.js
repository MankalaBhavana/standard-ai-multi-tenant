// A receipt saved without its rate can have the amounts entered later, even after the stock was added.
const { test, expect, stack, users, signedIn, apiSession } = require('./fixtures');

test('amounts forgotten on a GRN can be entered afterwards', async ({ page }) => {
  const unique = String(Date.now()).slice(-8);
  const medicine = `Grnmed ${unique}`;
  const api = await apiSession(users.admin);
  expect((await api.post('/api/pharmacy/suppliers', { data: { supplier_name: `Supplier ${unique}`, phone: '96' + unique } })).status(), 'supplier').toBe(200);
  const supplierId = (await (await api.get('/api/pharmacy/suppliers')).json()).suppliers.find((s) => s.supplier_name === `Supplier ${unique}`).id;
  const made = await api.post('/api/pharmacy/goods-receipts', { data: { supplier_id: supplierId, supplier_invoice_no: `INV-${unique}`,
    received_date: '2026-01-15', stock_source: 'CASH', items: [{ medicine_name: medicine, batch_no: 'G1', expiry_date: '2029-01-31', qty_received: 20, qty_accepted: 20, unit_type: 'Tablet' }] } });
  expect(made.status(), 'GRN without amounts').toBe(200);
  const { grn_id: grnId, grn_no: grnNo } = await made.json();
  expect((await api.post(`/api/pharmacy/goods-receipts/${grnId}/verify`)).status(), 'verify').toBe(200);
  await api.dispose();

  await signedIn(page, users.admin, stack.codeA);
  await page.goto('/pharmacy-purchases');
  await page.getByRole('button', { name: /GRN Inward History/ }).click();
  const row = page.getByRole('row').filter({ hasText: grnNo });
  await expect(row).toContainText('Amount missing');
  await page.getByRole('button', { name: `Edit amounts for ${grnNo}` }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(`Rate (₹) for ${medicine}`, { exact: true }).fill('4');
  await dialog.getByLabel(`MRP (₹) for ${medicine}`, { exact: true }).fill('6');
  await dialog.getByLabel(`GST % for ${medicine}`, { exact: true }).fill('5');
  await expect(dialog).toContainText('84.00');
  await page.screenshot({ path: 'output/grn-edit-amounts.png' });
  await dialog.getByRole('button', { name: 'Save amounts' }).click();
  await expect(row).toContainText('84.00');
  await expect(row).not.toContainText('Amount missing');

  const check = await apiSession(users.admin); // ends the browser's session, so it comes last
  const batch = (await (await check.get('/api/pharmacy/stock')).json()).batches.find((b) => b.medicine_name === medicine);
  expect([batch.qty_available, Number(batch.unit_price), Number(batch.purchase_price)], 'stock re-priced, quantity kept').toEqual([20, 6, 4]);
  const ledger = await (await check.get(`/api/pharmacy/suppliers/${supplierId}/ledger`)).text();
  expect(ledger).toContain('84');
  const bad = await check.put(`/api/pharmacy/goods-receipts/${grnId}/amounts`, { data: { items: [{ id: 999999, purchase_price: 1 }] } });
  expect(bad.status(), 'line of another receipt').toBe(400);
  await check.dispose();
});
