// Pre-booking scheduling, patients directory search/filters, and UI validation checks.
const { test, expect, stack, users, signedIn } = require('./fixtures');

test.describe('pre-booking, search, filters and validation', () => {
  test('pre-booking: validates required fields before booking', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/pre-booking');
    const posts = [];
    page.on('request', (r) => r.method() === 'POST' && r.url().includes('pre-booking') && posts.push(r.url()));
    await page.getByRole('button', { name: /Book Appointment ✓/ }).click();
    await page.waitForTimeout(1500);
    expect(posts, 'nothing is sent for an empty form').toEqual([]);
  });

  test('pre-booking: schedules a pre-appointment and finds it in the list', async ({ page }) => {
    const unique = String(Date.now()).slice(-7);
    const patientName = 'Pre' + [...unique].map((d) => 'abcdefghij'[d]).join('');
    const phone = '96' + unique + '0';
    await signedIn(page, users.admin);
    await page.goto('/pre-booking');
    await page.getByPlaceholder('Enter patient full name').fill(patientName);
    await page.getByPlaceholder('10-digit mobile').fill(phone);
    await page.getByPlaceholder('Age in years').fill('29');
    const dept = page.locator('select').filter({ has: page.locator('option', { hasText: 'General Medicine' }) }).first();
    if (await dept.isVisible().catch(() => false)) {
      await dept.selectOption({ label: 'General Medicine' });
    }
    const doctor = page.locator('select').filter({ has: page.locator('option', { hasText: stack.doctorNameA }) }).first();
    if (await doctor.isVisible().catch(() => false)) {
      await doctor.selectOption({ label: await doctor.locator('option', { hasText: stack.doctorNameA }).innerText() });
    }
    await page.getByRole('button', { name: 'Hour' }).or(page.getByPlaceholder('HH')).first().fill('10');
    await page.getByRole('button', { name: 'Minute' }).or(page.getByPlaceholder('MM')).first().fill('30');
    await page.getByPlaceholder(/Brief reason for appointment/).fill('Routine checkup');
    await page.getByRole('button', { name: /Book Appointment/i }).click();

    await page.getByRole('button', { name: /List of Pre-booked Patients/i }).click();
    await page.getByPlaceholder(/Search by patient name, mobile, doctor or reason/).fill(patientName);
    await expect(page.locator('main').getByText(patientName).first()).toBeVisible();
  });

  test('patients directory: search, filter tabs and clear work', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.goto('/patients');
    await page.getByRole('button', { name: 'Outpatient', exact: true }).click();
    await page.getByRole('button', { name: 'Inpatient', exact: true }).click();
    await page.getByRole('button', { name: 'All', exact: true }).click();
    await page.getByPlaceholder('Search name or phone...').fill('NoSuchPatientXYZ');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.getByRole('button', { name: 'Clear', exact: true }).click();
    await expect(page.getByPlaceholder('Search name or phone...')).toHaveValue('');
  });
});
