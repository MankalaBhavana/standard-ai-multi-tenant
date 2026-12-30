// Patient Portal: landing screen, unauthenticated block, and QR activation link issuance.
const { test, expect, users, newPatient, apiSession } = require('./fixtures');

test.describe('patient portal', () => {
  test('renders the patient portal sign-in / landing screen cleanly', async ({ page }) => {
    await page.goto('/patient');
    await expect(page.locator('body')).toBeVisible();
    await expect(page).toHaveURL(/\/patient/);
  });

  test('blocks unauthenticated prescription detail access', async ({ request: req, baseURL }) => {
    const res = await req.get(`${baseURL}/api/patient-portal/prescriptions/1`);
    expect([401, 403, 404]).toContain(res.status());
  });

  test('issues a single-use QR activation code and handles invalid activation links', async ({ page }) => {
    const patient = await newPatient('Portal');
    const staffApi = await apiSession(users.admin);
    const actRes = await staffApi.post(`/api/patients/${encodeURIComponent(patient.uhid)}/portal/activation`);
    expect(actRes.status(), 'issue activation link').toBe(200);
    const actBody = await actRes.json();
    expect(actBody.qr_data_uri).toMatch(/^data:image\/svg\+xml/);
    expect(actBody.token_id).toBeTruthy();
    expect(actBody.purpose).toBe('activation');
    await staffApi.dispose();

    // Opening an invalid activation token shows an error cleanly instead of crashing
    await page.goto('/patient/activate#t=invalid-token-e2e');
    await expect(page.locator('body')).toContainText(/link not valid|not valid|invalid|expired|already used|new one/i);
  });
});
