// One patient's inpatient stay, screen by screen, with each result checked in the next module.
const { test, expect, stack, users, signedIn, newPatient, apiSession } = require('./fixtures');

const selectWith = (page, option) => page.locator('select').filter({ has: page.locator('option', { hasText: option }) }).first();

test.describe.serial('inpatient stay from admission to discharge', () => {
  let patient;
  let bed;
  const wardDoctor = `ward_${Date.now()}`;
  test.beforeAll(async () => {
    patient = await newPatient('Ivan');
    const api = await apiSession(users.admin);
    const res = await api.post('/api/employees', { data: { username: wardDoctor, password: stack.password, full_name: stack.doctorNameA, user_type: 'normal',
      job_role: 'Doctor', doctor_name: stack.doctorNameA, module_access: ['dashboard', 'patients', 'ip-management'] } });
    expect(res.status(), 'ward doctor account').toBe(200);
    await api.dispose();
  });

  test('admission: refuses to admit without a patient', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/ip-admission');
    await page.getByRole('button', { name: 'Complete Admission & Allocate Bed' }).click();
    await expect(page.getByText(/search and select a registered patient/i)).toBeVisible();
  });

  test('admission: admits the patient into a bed', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/ip-admission');
    await page.getByPlaceholder('Search by name, phone, or UHID').fill(patient.uhid);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.getByText(patient.name).first().click();
    await page.locator('#ip-dept').selectOption({ index: 1 });
    const doctor = page.locator('#ip-doctor');
    await doctor.selectOption({ label: await doctor.locator('option', { hasText: stack.doctorNameA }).innerText() });
    await page.locator('#ip-type').selectOption({ index: 1 });
    await page.locator('#ip-acuity').selectOption({ index: 1 });
    await page.locator('#ip-reason').fill('Fever under observation');
    const free = page.getByRole('button', { name: /Bed GW-\d+.*Available/ }).first();
    bed = (await free.innerText()).match(/GW-\d+/)[0];
    await free.click();
    const saved = page.waitForResponse((r) => r.url().includes('/admissions') && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Complete Admission & Allocate Bed' }).click();
    expect((await saved).status()).toBe(200);
  });

  test('inpatient list and bed board show the admission', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/inpatient-patients');
    await expect(page.getByText(patient.name).first()).toBeVisible();
    await expect(page.getByText(bed).first()).toBeVisible();
    await page.goto('/bed-management');
    await expect(page.getByText(patient.name).first()).toBeVisible();
  });

  test('nursing: records vitals', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/nurse-station');
    await page.getByPlaceholder('Search patient, UHID, ward or bed').fill(patient.uhid);
    await page.locator('main').getByText(patient.name).filter({ visible: true }).last().click();
    await page.getByRole('button', { name: 'Vitals', exact: true }).click();
    await page.getByPlaceholder('120/80').fill('128/84');
    await page.getByPlaceholder('bpm').fill('88');
    await page.getByPlaceholder('98.6').fill('100.4');
    await page.getByRole('button', { name: 'Record vitals' }).click();
    await expect(page.getByText('No vitals recorded yet.')).toHaveCount(0);
    await expect(page.getByText('128/84').first()).toBeVisible();
  });

  test('doctor: sees the admitted patient and saves a progress note', async ({ page }) => {
    await signedIn(page, wardDoctor);
    await page.goto('/doctor-clinicals');
    await page.locator('main').getByText(patient.name).filter({ visible: true }).first().click();
    await page.getByPlaceholder('Patient complaints, overnight events, symptoms, daily observations').fill('Fever settling overnight');
    await page.getByPlaceholder('Working or updated diagnosis').fill('Viral fever');
    const saved = page.waitForResponse((r) => r.url().includes('/doctor-notes') && r.request().method() === 'POST');
    await page.getByRole('button', { name: /save/i }).last().click();
    expect((await saved).status()).toBe(200);
    await expect(page.getByText('Fever settling overnight').first()).toBeVisible();
  });

  test('billing: discharge bill shows the bed and can be settled', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/billing-ip-discharge');
    await page.getByPlaceholder('Search admission ID, patient name, or UHID').fill(patient.uhid);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByRole('heading', { name: new RegExp(patient.name) })).toBeVisible();
    await expect(page.getByText(`General Ward · ${bed}`, { exact: true })).toBeVisible();
    await expect(page.getByText('No Bed Allocated')).toHaveCount(0);
    await page.getByRole('button', { name: /Review & finalise bill/ }).click();
    const dialog = page.locator('.ui-modal, .modal-card, [role=dialog]').last();
    await dialog.locator('select').filter({ has: page.locator('option', { hasText: /Cash/ }) }).first().selectOption({ label: 'Cash' });
    const done = page.waitForResponse((r) => r.url().endsWith('/api/billing/ip-discharge/finalise'));
    await dialog.getByRole('button', { name: /finali[sz]e|confirm/i }).last().click();
    expect((await done).status()).toBe(200);
    await expect(page.getByText(/finalized successfully/i)).toBeVisible();
  });

  test('after discharge the bed is free and the patient is listed as discharged', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/bed-management');
    await expect(page.getByText(/Active Inpatient Bed Allocations/)).toBeVisible();
    await expect(page.getByText(patient.name)).toHaveCount(0);
    await page.goto('/inpatient-patients');
    await expect(page.getByText(patient.name)).toHaveCount(0);
    await page.getByRole('button', { name: 'Discharged Patients' }).click();
    await expect(page.getByText(patient.name).first()).toBeVisible();
  });
});
