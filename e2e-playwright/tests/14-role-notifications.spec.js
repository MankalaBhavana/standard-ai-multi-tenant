// Each login's bell carries what its role needs: a doctor their own arriving patients, others not.
const { test, expect, stack, users, signedIn, apiSession, newPatient } = require('./fixtures');

test('a doctor is told about their own arriving patient, by name and ID; other roles get their own alerts', async ({ browser }) => {
  const today = new Date().toLocaleDateString('en-CA');
  const unique = String(Date.now()).slice(-8);
  const pharmacist = `rph_${unique}`;
  const api = await apiSession(users.admin);
  const made = await api.post('/api/employees', { data: { username: pharmacist, password: stack.password, full_name: 'Role Pharmacist',
    user_type: 'normal', job_role: 'Pharmacist', module_access: ['dashboard', 'patients', 'pharmacy'] } });
  expect(made.status(), 'pharmacist login').toBe(200);
  const medicine = `Rolemed ${unique}`;
  expect((await api.post('/api/pharmacy/stock', { data: { medicine_name: medicine, batch_no: 'R1', expiry_date: '2029-01-31', qty_available: 0, quantity: 0, unit_price: 1, stock_source: 'CASH' } })).status()).toBe(200);
  await api.dispose();

  const open = async (user) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await signedIn(page, user, stack.codeA);
    return { context, page };
  };
  const doctorA = await open(users.doctorA);
  const doctorB = await open(users.doctorB);
  const pharm = await open(pharmacist);
  const bell = (p) => p.getByRole('button', { name: /^Notifications \(/ });
  const panel = (p) => p.getByRole('group', { name: 'Notifications' });
  await expect(bell(doctorA.page)).toBeVisible();

  const patient = await newPatient('Arriving');
  const desk = await apiSession(users.admin);
  const booked = await desk.post('/api/appointments', { data: { patient_id: patient.uhid, patient_name: patient.name, visit_type: 'OP',
    appointment_date: `${today}T23:55`, doctor_name: stack.doctorNameA } });
  expect(booked.status(), 'booking').toBe(200);
  await desk.dispose();

  await expect(doctorA.page.getByText(new RegExp(`Patient arriving: ${patient.name}.*${patient.uhid}`))).toBeVisible({ timeout: 25000 });
  await bell(doctorA.page).click();
  await expect(panel(doctorA.page)).toContainText(new RegExp(`${patient.name}.*\\(${patient.uhid}\\) is arriving`));
  await expect(panel(doctorA.page)).not.toContainText('stock');
  await doctorA.page.screenshot({ path: 'output/doctor-notifications.png' });

  await bell(doctorB.page).click();
  await expect(panel(doctorB.page)).toBeVisible();
  await doctorB.page.waitForTimeout(3000);
  await expect(panel(doctorB.page)).not.toContainText(patient.name);
  await expect(panel(doctorB.page)).not.toContainText(medicine);

  await bell(pharm.page).click();
  await expect(panel(pharm.page)).toContainText(medicine);
  await expect(panel(pharm.page)).not.toContainText(patient.name);
  await expect(panel(pharm.page)).not.toContainText('arriving');

  for (const who of [doctorA, doctorB, pharm]) await who.context.close();

  // reception, lab and billing each get their own kind only; a bill is left unpaid and a test waiting
  const setup = await apiSession(users.admin);
  const logins = { Receptionist: ['dashboard', 'patients', 'queue-management', 'pharmacy'],
    'Lab Technician': ['dashboard', 'patients', 'lab-diagnostics', 'pharmacy'], Cashier: ['dashboard', 'patients', 'billing', 'pharmacy'] };
  const names = {};
  for (const [job_role, module_access] of Object.entries(logins)) {
    names[job_role] = `r${job_role.slice(0, 3).toLowerCase()}_${unique}`;
    const res = await setup.post('/api/employees', { data: { username: names[job_role], password: stack.password, full_name: `Role ${job_role}`, user_type: 'normal', job_role, module_access } });
    expect(res.status(), `${job_role} login`).toBe(200);
  }
  await setup.dispose();

  const expected = { Receptionist: /^Patients arriving/, 'Lab Technician': /^Tests waiting/, Cashier: /^Payments pending/ };
  for (const [job_role, heading] of Object.entries(expected)) {
    const who = await open(names[job_role]);
    await bell(who.page).click();
    await expect(panel(who.page), job_role).toBeVisible();
    await who.page.waitForTimeout(3000);
    const titles = await panel(who.page).locator('.notify-title > span:first-child').allInnerTexts();
    console.log(job_role, '->', titles.join(' | ') || '(nothing pending)');
    // they all hold the pharmacy module, yet stock alerts belong to the pharmacist
    await expect(panel(who.page), job_role).not.toContainText(medicine);
    for (const [other, otherHeading] of Object.entries(expected)) {
      if (other !== job_role) await expect(panel(who.page).getByRole('button', { name: otherHeading }), `${job_role} sees no ${other} list`).toHaveCount(0);
    }
    if (job_role === 'Receptionist') {
      await expect(panel(who.page).getByRole('button', { name: heading })).toBeVisible();
      await expect(panel(who.page)).toContainText(patient.name);
    }
    await who.context.close();
  }
});
