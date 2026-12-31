// A medicine written in Doctor Clinicals appears on the pharmacist's open IP Dispense screen by itself.
const { test, expect, stack, users, signedIn, apiSession, newPatient } = require('./fixtures');

test('a doctor clinicals medicine reaches IP Dispense without a reload', async ({ browser }) => {
  const patient = await newPatient('Wardmed');
  const pharmacist = `pharm_${String(Date.now()).slice(-8)}`;
  const api = await apiSession(users.admin);
  const created = await api.post('/api/employees', { data: { username: pharmacist, password: stack.password, full_name: 'Ward Pharmacist',
    user_type: 'normal', job_role: 'Pharmacist', module_access: ['dashboard', 'patients', 'pharmacy'] } });
  expect(created.status(), 'pharmacist login').toBe(200);
  const bed = { ward: 'General Ward', room_no: 'T1', bed_no: `T-${String(Date.now()).slice(-6)}`, daily_rate: 100 };
  expect((await api.post('/api/beds', { data: bed })).status(), 'bed').toBe(200);
  const allot = await api.post('/api/bed/allot', { data: { patient_id: patient.uhid, ward: bed.ward, room_no: bed.room_no,
    bed_no: bed.bed_no, amount_per_day: 100, total_days: 1, total_amount: 100 } });
  expect(allot.status(), 'bed allotment').toBe(200);
  const stay = (await (await api.get('/api/bed/occupancy')).json()).occupied.find((o) => o.patient_id === patient.uhid);
  const vitals = await api.post(`/api/patients/${patient.uhid}/vitals`, { data: { bp: '118/76', pulse: 81, spo2: 98, admission_id: stay.admission_id } });
  expect(vitals.status(), 'vitals').toBe(200);
  // two batches, so that an order for 10 has to take 4 from the earlier one and 6 from the later one
  const medicine = `Cartmed ${String(Date.now()).slice(-6)}`;
  for (const [batch_no, qty, expiry_date] of [['EARLY', 4, '2028-01-31'], ['LATE', 100, '2029-01-31']]) {
    const res = await api.post('/api/pharmacy/stock', { data: { medicine_name: medicine, batch_no, expiry_date, qty_available: qty, quantity: qty, unit_price: 2.5, stock_source: 'CASH' } });
    expect(res.status(), `stock ${batch_no}`).toBe(200);
  }
  await api.dispose();

  const open = async (user, path) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await signedIn(page, user, stack.codeA);
    await page.evaluate((id) => localStorage.setItem('selected_pharmacy_patient', id), patient.uhid);
    await page.goto(path);
    return { context, page };
  };
  const pharmacy = await open(pharmacist, '/pharmacy-ip-dispense');
  const doctor = await open(users.admin, '/doctor-clinicals');
  await expect(pharmacy.page.getByText(patient.name).first()).toBeVisible();
  const orders = pharmacy.page.getByRole('region', { name: "Doctor's medicine orders" });
  await expect(orders).toHaveCount(0);
  await pharmacy.page.evaluate(() => { window.notReloaded = true; });

  const d = doctor.page;
  await d.locator('main').getByText(patient.name).filter({ visible: true }).first().click();
  await d.getByPlaceholder('Medicine name...').first().fill(medicine);
  await d.getByPlaceholder('e.g. 1-0-1 / SOS').first().fill('1-0-1');
  await d.locator('select', { has: d.locator('option', { hasText: '5 Days' }) }).first().selectOption('5 Days');
  await d.getByRole('button', { name: /save/i }).last().click();
  await expect(d.getByText(/sent to IP Dispense/)).toBeVisible();
  const saved = Date.now();
  // the doctor's own history lists what was ordered, also after a reload
  const history = d.getByRole('region', { name: 'Medicines ordered this stay' });
  await expect(history.getByText(new RegExp(medicine))).toBeVisible();
  await d.reload();
  await d.locator('main').getByText(patient.name).filter({ visible: true }).first().click();
  await expect(history.getByText(new RegExp(medicine))).toBeVisible();
  await history.screenshot({ path: 'output/clinical-history.png' });

  await expect(orders.getByText(medicine)).toBeVisible();
  console.log('time to appear -', ((Date.now() - saved) / 1000).toFixed(1), 's');
  expect(await pharmacy.page.evaluate(() => window.notReloaded), 'page was not reloaded').toBe(true);
  await pharmacy.page.screenshot({ path: 'output/ip-dispense-orders.png', fullPage: true });
  const p = pharmacy.page;
  await orders.getByRole('button', { name: 'Issue Medicine' }).click();
  await expect(orders.getByRole('button', { name: 'In cart' })).toBeDisabled();
  const lines = p.locator('tbody tr').filter({ hasText: medicine });
  await expect(lines).toHaveCount(2);
  await expect(lines.nth(0)).toContainText(/EARLY.*4.*10\.00/s);
  await expect(lines.nth(1)).toContainText(/LATE.*6.*15\.00/s);
  // no more than the doctor ordered
  await lines.nth(1).getByRole('button', { name: '+' }).click();
  await expect(p.getByText(/The doctor ordered 10 more/)).toBeVisible();
  await p.waitForTimeout(6000); // a live refresh must leave the cart alone
  await expect(lines).toHaveCount(2);
  await p.screenshot({ path: 'output/ip-dispense-cart.png', fullPage: true });

  const done = p.waitForResponse((r) => r.url().includes('/ward-indents/') && r.url().endsWith('/dispense'));
  await p.getByRole('button', { name: 'Confirm & Dispense to Inpatient' }).click();
  expect((await done).status()).toBe(200);
  await expect(orders).toHaveCount(0);
  await expect(lines.filter({ has: p.getByRole('button', { name: '+' }) })).toHaveCount(0);

  const check = await apiSession(pharmacist);
  const indents = (await (await check.get('/api/pharmacy/ward-indents')).json()).indents.filter((i) => i.patient_id === patient.uhid);
  const items = indents.flatMap((i) => i.items);
  expect(items.map((i) => [i.quantity_ordered, i.quantity_dispensed, i.status])).toEqual([[10, 10, 'dispensed']]);
  const stock = (await (await check.get('/api/pharmacy/stock')).json()).batches.filter((b) => b.medicine_name === medicine);
  expect(Object.fromEntries(stock.map((b) => [b.batch_no, b.qty_available]))).toMatchObject({ LATE: 94 });
  expect(stock.reduce((n, b) => n + b.qty_available, 0)).toBe(94);
  await check.dispose();
  // the doses now due are announced, with the patient's latest vitals
  await d.goto('/nurse-station');
  await d.getByRole('button', { name: /^Notifications \(/ }).click();
  const notices = d.getByRole('group', { name: 'Notifications' });
  await expect(notices.getByRole('button', { name: /^Medicines to give/ })).toBeVisible();
  await expect(notices).toContainText(new RegExp(`${patient.name}.*${medicine}.*(overdue since|due now|next at).*BP 118/76, Pulse 81`));
  await d.screenshot({ path: 'output/nurse-notifications.png' });
  await d.keyboard.press('Escape');
  // the nurse can then give a dose; a later one asks for a reason, in a dialog that is on screen
  await d.locator('main').getByText(patient.name).filter({ visible: true }).first().click();
  const give = d.getByRole('button', { name: 'Administer', exact: true });
  await expect(give.first()).toBeVisible();
  const doses = await give.count();
  await give.last().click(); // days ahead, at the bottom of a long list
  const dialog = d.getByRole('dialog');
  await expect(dialog).toContainText('Give this dose early?');
  await expect(dialog.getByRole('button', { name: 'Confirm administered' })).toBeInViewport();
  await dialog.locator('textarea').fill('Doctor advised to give now');
  await d.screenshot({ path: 'output/administer-dialog.png' });
  await dialog.getByRole('button', { name: 'Confirm administered' }).click();
  await expect(d.getByText(/marked given/)).toBeVisible();
  await expect(give).toHaveCount(doses - 1);

  // the recorded dose shows wherever the stay is reviewed
  const administered = d.getByRole('region', { name: 'Medication administration history' });
  const row = administered.getByRole('row').filter({ hasText: medicine });
  await expect(row).toContainText('Given');
  await expect(row).toContainText('Doctor advised to give now');
  await d.goto('/doctor-clinicals');
  await d.locator('main').getByText(patient.name).filter({ visible: true }).first().click();
  await expect(row).toContainText('Given');
  await row.scrollIntoViewIfNeeded();
  await administered.screenshot({ path: 'output/administration-history.png' });

  const records = await apiSession(users.admin);
  const journey = await (await records.get(`/api/patients/${patient.uhid}/journey`)).json();
  expect(journey.events.filter((e) => e.type === 'medication_dose').map((e) => e.subtitle).join()).toContain(medicine);
  const summary = await records.get(`/api/patients/${patient.uhid}/discharge-summary`);
  expect(summary.status()).toBe(200);
  expect((await summary.json()).records.medication_administration.map((x) => [x.medicine_name, x.status])).toContainEqual([medicine, 'given']);
  await records.dispose();

  for (const who of [pharmacy, doctor]) await who.context.close();
});
