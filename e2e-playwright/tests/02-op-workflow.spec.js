// One patient's outpatient visit, screen by screen, with each result checked in the next module.
const { test, expect, stack, users, signedIn } = require('./fixtures');

// The registration form keeps letters only, so the unique part of the name is spelled in letters.
const unique = String(Date.now()).slice(-8);
const name = 'Opal' + [...unique].map((d) => 'abcdefghij'[d]).join('');
const phone = '98' + unique;
// WCAG contrast ratio of two CSS rgb() colours.
const contrast = (a, b) => {
  const light = (c) => c.match(/[\d.]+/g).slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const selectWith = (page, option) => page.locator('select').filter({ has: page.locator('option', { hasText: option }) }).first();

test.describe.serial('outpatient visit from registration to payment', () => {
  let uhid;

  test('front office: registration shows what is missing', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/add');
    await page.getByRole('button', { name: 'Register Patient', exact: true }).click();
    await expect(page.getByText(/required|please enter|fill/i).first()).toBeVisible();
  });

  test('front office: registers the patient and books a consultation', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/add');
    await page.getByPlaceholder('Enter patient name', { exact: true }).fill(name);
    await page.getByPlaceholder('Enter last name (optional)').fill('Walker');
    await page.getByPlaceholder('Enter age or select DOB').fill('34');
    await selectWith(page, 'Female').selectOption({ label: 'Female' });
    await page.getByPlaceholder('10-digit mobile').fill(phone);
    await page.getByRole('button', { name: 'Register Patient', exact: true }).click();
    const done = page.getByRole('button', { name: /Patient Registered \(/ });
    await expect(done).toBeVisible();
    uhid = (await done.innerText()).match(/\((.+)\)/)[1];

    await selectWith(page, 'General Medicine').selectOption({ label: 'General Medicine' });
    const doctors = selectWith(page, stack.doctorNameA);
    await doctors.selectOption({ label: await doctors.locator('option', { hasText: stack.doctorNameA }).innerText() });
    await selectWith(page, 'New Consultation').selectOption({ label: 'New Consultation (Full Fee)' });
    await selectWith(page, 'Cash Counter').selectOption('Cash');
    await page.getByRole('button', { name: /Book Appointment & Add to Queue/ }).click();
    await expect(page.getByText(/token/i).first()).toBeVisible();
  });

  test('queue: the patient is waiting and is called in', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/op-queue-management');
    await page.getByPlaceholder('Search by name, UHID or phone...').fill(name);
    await expect(page.getByText(name).first()).toBeVisible();
    await page.getByRole('button', { name: 'Call Patient' }).first().click();
    await expect(page.getByText(/moved to In Consultation/)).toBeVisible();
  });

  test('doctor: writes the prescription and completes the consultation', async ({ page, log }) => {
    await signedIn(page, users.doctorA);
    await page.goto('/doctor-prescription');
    await page.getByText(name).first().click();
    await expect(page.getByPlaceholder('Patient Full Name')).toHaveValue(new RegExp(name));
    await page.getByPlaceholder('e.g. Viral Fever / Acute Bronchitis').fill('Viral Fever');
    await page.getByPlaceholder('Medicine name...').first().fill(stack.medicine);
    await page.getByPlaceholder('Dosage').first().fill('500mg');
    await page.getByPlaceholder('e.g. 1-0-1 / SOS').first().fill('1-0-1');
    await page.evaluate(() => { window.print = () => {}; });
    const saved = page.waitForResponse((r) => r.url().endsWith('/api/prescriptions') && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Complete Consultation' }).last().click();
    expect((await saved).status()).toBe(200);
    expect(log.filter((l) => l.includes('403') && l.includes('/api/pharmacy/medicines')), 'no 403 on pharmacy medicines').toEqual([]);
  });

  test('queue: the visit now shows as completed', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/op-queue-management');
    await page.getByRole('button', { name: /Completed \(\d+\)/ }).click();
    await page.getByPlaceholder('Search by name, UHID or phone...').fill(name);
    await expect(page.getByText(name).first()).toBeVisible();
  });

  test('pharmacy: the e-prescription arrives and is dispensed', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/pharmacy-op-dispense');
    await expect(page.getByText(name).first()).toBeVisible();
    await page.getByRole('button', { name: /load|dispense this|open|fill/i }).first().click();
    await page.getByPlaceholder('Enter qty').first().waitFor();
    await page.getByRole('button', { name: /Confirm & Dispense/ }).click();
    await expect(page.getByText('Dispense Complete!')).toBeVisible();
    await expect(page.getByText('Due Balance:')).toBeVisible();
    // the label must be readable on its button
    const colours = await page.getByRole('button', { name: 'Print Invoice' }).evaluate((b) => [getComputedStyle(b).color, getComputedStyle(b).backgroundColor]);
    expect(contrast(...colours), `Print Invoice text ${colours[0]} on ${colours[1]}`).toBeGreaterThan(3);
  });

  test('billing: the visit and the medicines are on the patient\'s bills', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/billing-patient-bills');
    await page.getByPlaceholder('Name, UHID or bill number').fill(uhid);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByText(name).first()).toBeVisible();
    await expect(page.getByText(/INV-OP-/)).toBeVisible();
    await expect(page.getByText(/INV-PHM-/)).toBeVisible();
    await expect(page.getByText('₹500').first()).toBeVisible();
    await expect(page.getByRole('tab', { name: /Unpaid 0/ }).or(page.getByRole('button', { name: /Unpaid\s*0/ })).first()).toBeVisible();
  });
});
