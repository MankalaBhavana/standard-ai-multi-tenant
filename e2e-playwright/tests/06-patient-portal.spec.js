// Patient Portal: the patient scans the hospital's QR code, creates a password, signs in and reads the prescription.
const path = require('path');
const { test, expect, stack, users, newPatient, apiSession } = require('./fixtures');

const PASSWORD = 'Portal-pass-2468';

// What a phone camera does: read the link out of the QR picture.
async function scan(page, dataUri) {
  await page.goto('/patient');
  await page.addScriptTag({ path: path.join(__dirname, '..', 'node_modules', 'jsqr', 'dist', 'jsQR.js') });
  return page.evaluate(async (src) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: 600, height: 600 });
    const draw = canvas.getContext('2d');
    draw.fillStyle = '#fff';
    draw.fillRect(0, 0, 600, 600);
    draw.drawImage(image, 0, 0, 600, 600);
    return window.jsQR(draw.getImageData(0, 0, 600, 600).data, 600, 600).data;
  }, dataUri);
}

test.describe.serial('patient portal', () => {
  let patient, link, loginId, someoneElses;

  test.beforeAll(async () => {
    patient = await newPatient('Portia');
    const other = await newPatient('Other');
    const api = await apiSession(users.admin);
    const prescribe = async (uhid, medicine) => {
      const res = await api.post('/api/prescriptions', { data: { patient_id: uhid, doctor_name: stack.doctorNameA, diagnosis: 'Migraine',
        medicines: [{ medicine_name: medicine, dosage: '250mg', frequency: '1-0-1', duration: '5 days' }] } });
      expect(res.status(), 'prescription').toBe(200);
      return (await res.json()).prescription_id;
    };
    await prescribe(patient.uhid, 'Portalmycin');
    someoneElses = await prescribe(other.uhid, 'Privatol');
    const issued = await api.post(`/api/patients/${patient.uhid}/portal/activation`);
    expect(issued.status(), 'activation code').toBe(200);
    link = (await issued.json()).qr_data_uri;
    await api.dispose();
  });

  test('the QR code activates an account, once', async ({ page }) => {
    const url = new URL(await scan(page, link));
    expect(url.pathname).toBe('/patient/activate');
    const activate = stack.baseUrl + url.pathname + url.hash;
    await page.goto('about:blank');
    await page.goto(activate);
    await page.getByLabel('Create a password').fill(PASSWORD);
    await page.getByLabel('Confirm password').fill(PASSWORD);
    await expect(page.getByRole('button', { name: 'Create account' })).toBeDisabled(); // terms not accepted yet
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('heading', { name: 'Your account is ready' })).toBeVisible();
    loginId = (await page.locator('.pp-loginid').innerText()).trim();

    await page.goto('about:blank');
    await page.goto(activate);
    await expect(page.getByRole('heading', { name: 'Link not valid' })).toBeVisible();
  });

  const signInPatient = async (page, password) => {
    await page.goto('/patient');
    await page.locator('#pp-login').fill(loginId);
    await page.locator('input[type=password]').fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
  };

  test('refuses a wrong password', async ({ page }) => {
    await signInPatient(page, 'Wrong-pass-2468');
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  });

  test('shows the patient their prescription and nobody else\'s', async ({ page }) => {
    await signInPatient(page, PASSWORD);
    await page.getByRole('button', { name: 'See all' }).click();
    await page.getByRole('button', { name: 'View' }).first().click();
    await expect(page.getByText('Portalmycin').first()).toBeVisible();
    await expect(page.getByText('Privatol')).toHaveCount(0);
    const other = await page.request.get(`/api/patient-portal/prescriptions/${someoneElses}`);
    expect([403, 404]).toContain(other.status());
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.locator('#pp-login')).toBeVisible();
  });

  test('gives nothing without signing in', async ({ page }) => {
    const res = await page.request.get(`/api/patient-portal/prescriptions/${someoneElses}`);
    expect([401, 403]).toContain(res.status());
  });
});
