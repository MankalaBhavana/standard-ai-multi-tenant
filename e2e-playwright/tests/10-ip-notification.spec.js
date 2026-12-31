// A patient registered as an inpatient is announced on other users' open screens by itself.
const { test, expect, stack, users, signedIn, apiSession } = require('./fixtures');

test('an IP registration notifies the admission desk without a reload, and only in its own hospital', async ({ browser }, info) => {
  const unique = String(Date.now()).slice(-8);
  const name = 'Inbed' + [...unique].map((d) => 'abcdefghij'[d]).join('');

  // a staff login (not an admin) whose role includes Inpatient Admission
  const clerk = `ward_${unique}`;
  const api = await apiSession(users.admin);
  const created = await api.post('/api/employees', { data: { username: clerk, password: stack.password, full_name: 'Ward Clerk',
    user_type: 'normal', job_role: 'Receptionist', module_access: ['dashboard', 'patients', 'ip-management'] } });
  expect(created.status(), 'ward clerk login').toBe(200);
  await api.dispose();

  const open = async (user, code, path) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const received = []; // every API answer this browser was given
    context.on('response', async (r) => {
      if (r.url().includes('/api/')) received.push(await r.text().catch(() => ''));
    });
    await signedIn(page, user, code);
    await page.goto(path);
    return { context, page, received };
  };
  const registrar = await open(users.admin, stack.codeA, '/add');
  const admissionDesk = await open(clerk, stack.codeA, '/ip-admission');
  const otherHospital = await open(users.adminB, stack.codeB, '/ip-admission');
  const panel = (page) => page.getByRole('region', { name: 'New inpatient registrations' }).or(page.getByRole('status', { name: 'New inpatient registrations' }));
  const bell = (page) => page.locator('[data-page="ip-admission"] .sidebar-notify');
  // the desk is first somewhere else in the app, then on the admission screen
  const elsewhere = await admissionDesk.context.newPage();
  await elsewhere.goto('/dashboard');
  await expect(bell(elsewhere)).toHaveCount(0);
  for (const p of [admissionDesk.page, elsewhere]) await p.evaluate(() => { window.notReloaded = true; });

  const form = registrar.page;
  await form.getByText('Inpatient (IP)', { exact: true }).click();
  await form.getByPlaceholder('Enter patient name', { exact: true }).fill(name);
  await form.getByPlaceholder('Enter last name (optional)').fill('Walker');
  await form.getByPlaceholder('Enter age or select DOB').fill('52');
  await form.locator('select', { has: form.locator('option', { hasText: 'Female' }) }).first().selectOption({ label: 'Female' });
  await form.getByPlaceholder('10-digit mobile').fill('96' + unique);
  await form.getByRole('button', { name: 'Register Patient', exact: true }).click();
  await expect(form.getByRole('button', { name: /Patient Registered \(/ })).toBeVisible();
  const registered = Date.now();

  await expect(panel(admissionDesk.page).getByText(name)).toBeVisible();
  info.annotations.push({ type: 'time to appear', description: `${((Date.now() - registered) / 1000).toFixed(1)} s` });
  console.log('time to appear -', ((Date.now() - registered) / 1000).toFixed(1), 's');
  await expect(bell(admissionDesk.page)).toHaveText('1');
  await expect(bell(elsewhere)).toHaveText('1');
  await expect(bell(registrar.page)).toHaveText('1');
  await expect(elsewhere.getByText(/New inpatient registration:/)).toBeVisible();
  await admissionDesk.page.screenshot({ path: 'output/ip-notification.png' });

  // collapsed menu keeps the bell
  await elsewhere.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(bell(elsewhere)).toBeVisible();
  await elsewhere.screenshot({ path: 'output/ip-notification-collapsed.png' });

  // admitting from the panel clears the notification for everyone
  const desk = admissionDesk.page;
  await panel(desk).getByRole('listitem').filter({ hasText: name }).getByRole('button', { name: 'Admit' }).click();
  const pick = async (option) => {
    const select = desk.locator('select', { has: desk.locator('option', { hasText: option }) }).first();
    await select.selectOption({ label: await select.locator('option', { hasText: option }).first().innerText() });
  };
  await pick('General Medicine');
  await pick(stack.doctorNameA);
  await pick('Planned / Elective');
  await pick('Stable');
  await desk.getByPlaceholder(/e\.g\. Acute exacerbation/).fill('Observation');
  await desk.getByRole('button', { name: /Complete Admission & Allocate Bed/ }).click();
  await expect(desk.getByText(/Inpatient Admission confirmed/)).toBeVisible();
  await expect(panel(desk)).toHaveCount(0);
  for (const p of [desk, elsewhere, registrar.page]) await expect(bell(p)).toHaveCount(0);

  for (const p of [desk, elsewhere]) expect(await p.evaluate(() => window.notReloaded), 'page was not reloaded').toBe(true);
  expect(otherHospital.received.join('\n')).not.toContain(name);
  await expect(bell(otherHospital.page)).toHaveCount(0);
  for (const who of [registrar, admissionDesk, otherHospital]) await who.context.close();
});
