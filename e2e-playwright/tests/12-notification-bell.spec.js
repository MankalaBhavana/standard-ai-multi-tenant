// The notification bell reports stock problems and emergency arrivals, and only what a login may open.
const { test, expect, stack, users, signedIn, apiSession } = require('./fixtures');

test('the bell shows stock problems and a new emergency patient without a reload', async ({ browser }) => {
  const unique = String(Date.now()).slice(-8);
  const letters = [...unique].map((d) => 'abcdefghij'[d]).join('');
  const [outName, lowName] = [`Aaout ${unique}`, `Aalow ${unique}`];
  const clerk = `clerk_${unique}`;
  const api = await apiSession(users.admin);
  for (const [medicine_name, qty] of [[outName, 0], [lowName, 3]]) {
    const res = await api.post('/api/pharmacy/stock', { data: { medicine_name, batch_no: 'B1', expiry_date: '2029-01-31', qty_available: qty, quantity: qty, unit_price: 1, stock_source: 'CASH' } });
    expect(res.status(), medicine_name).toBe(200);
  }
  const made = await api.post('/api/employees', { data: { username: clerk, password: stack.password, full_name: 'Emergency Clerk',
    user_type: 'normal', job_role: 'Receptionist', module_access: ['dashboard', 'patients', 'emergency'] } });
  expect(made.status(), 'clerk login').toBe(200);
  await api.dispose();

  const open = async (user, code) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await signedIn(page, user, code);
    return { context, page };
  };
  const admin = await open(users.admin, stack.codeA);
  const desk = await open(clerk, stack.codeA);
  const other = await open(users.adminB, stack.codeB);
  const bell = (p) => p.getByRole('button', { name: /^Notifications \(/ });
  const panel = (p) => p.getByRole('group', { name: 'Notifications' });

  await bell(admin.page).click();
  await expect(panel(admin.page)).toContainText(outName);
  await expect(panel(admin.page)).toContainText(`${lowName} · 3 left`);
  await admin.page.keyboard.press('Escape');
  await expect(panel(admin.page)).toHaveCount(0);
  // on the dashboard the bell sits in the header, and does not blink without an emergency
  const header = (p) => p.locator('.hosp-dashboard-top');
  await expect(bell(header(admin.page))).toBeVisible();
  await expect(bell(other.page)).not.toHaveClass(/urgent/);
  await admin.page.evaluate(() => { window.notReloaded = true; });

  const registrar = await apiSession(users.doctorA); // another login registers the arrival
  const name = `Erpat${letters}`;
  const res = await registrar.post('/api/patients', { data: { name, last_name: 'Casualty', phone: '95' + unique, gender: 'Male', age: 50, visit_type: 'EMERGENCY' } });
  expect(res.status(), 'emergency registration').toBe(200);
  await registrar.dispose();

  await expect(admin.page.getByText(new RegExp(`Emergency patient arrived: ${name}`))).toBeVisible({ timeout: 20000 });
  await expect(bell(header(admin.page))).toHaveClass(/urgent/);
  await expect(bell(admin.page)).toHaveCSS('animation-name', 'notify-blink');
  await bell(admin.page).click();
  await expect(panel(admin.page)).toContainText(name);
  await admin.page.screenshot({ path: 'output/notification-bell.png' });
  expect(await admin.page.evaluate(() => window.notReloaded), 'page was not reloaded').toBe(true);
  // a removed line stays removed, also after a reload, and can be brought back
  const before = await panel(admin.page).getByRole('listitem').count();
  await panel(admin.page).getByRole('button', { name: new RegExp(`^Remove: ${name}`) }).click();
  await expect(panel(admin.page)).not.toContainText(name);
  await expect(bell(admin.page)).not.toHaveClass(/urgent/);
  await panel(admin.page).getByRole('button', { name: 'Clear all: Out of stock' }).click();
  await expect(panel(admin.page)).not.toContainText(outName);
  await admin.page.screenshot({ path: 'output/notification-removed.png' });
  await admin.page.reload();
  await bell(admin.page).click();
  await expect(panel(admin.page)).toContainText(lowName);
  await expect(panel(admin.page)).not.toContainText(name);
  await panel(admin.page).getByRole('button', { name: /^Show removed/ }).click();
  await expect(panel(admin.page)).toContainText(name);
  await expect(panel(admin.page)).toContainText(outName);
  await expect(panel(admin.page).getByRole('listitem')).toHaveCount(before);
  await expect(bell(admin.page)).toHaveClass(/urgent/);
  await admin.page.evaluate(() => { window.notReloaded = true; });
  await panel(admin.page).getByRole('button', { name: /^Emergency patients/ }).click();
  await expect(admin.page).toHaveURL(/emergency-worklist/);
  // away from the dashboard there is still exactly one bell, still blinking
  await expect(bell(admin.page)).toHaveCount(1);
  await expect(bell(admin.page)).toHaveClass(/urgent/);

  // no pharmacy access: emergencies yes, stock no
  await bell(desk.page).click();
  await expect(panel(desk.page)).toContainText(name, { timeout: 20000 });
  await expect(panel(desk.page)).not.toContainText(outName);
  await expect(panel(desk.page)).not.toContainText('stock');

  // the other hospital hears nothing of it
  await bell(other.page).click();
  await expect(panel(other.page)).toBeVisible();
  await expect(panel(other.page)).not.toContainText(name);
  await expect(panel(other.page)).not.toContainText(outName);
  for (const who of [admin, desk, other]) await who.context.close();
});
