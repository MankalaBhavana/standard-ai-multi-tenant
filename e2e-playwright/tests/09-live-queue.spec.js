// A consultation started by one signed-in user appears on the assigned doctor's open screen by itself.
// Separate browser contexts are separate "browsers": own cookies, own session.
const { test, expect, stack, users, signedIn, apiSession, newPatient } = require('./fixtures');

const queueOf = (page) => page.getByRole('region', { name: 'OPD patient queue' });
const DIAGNOSIS = 'e.g. Viral Fever / Acute Bronchitis';

test('a started consultation reaches the right doctor, and nobody else, without a reload', async ({ browser }, info) => {
  const today = new Date().toLocaleDateString('en-CA');
  const patients = [await newPatient('Liveone'), await newPatient('Livetwo'), await newPatient('Livethree')];
  const doctorNames = [stack.doctorNameA, stack.doctorNameB, stack.doctorNameA];
  const api = await apiSession(users.admin);
  for (const [i, p] of patients.entries()) {
    const res = await api.post('/api/appointments', { data: { patient_id: p.uhid, patient_name: p.name, visit_type: 'OP',
      appointment_date: `${today}T23:${40 + i}`, doctor_name: doctorNames[i] } });
    expect(res.status(), `booking ${i}`).toBe(200);
    p.appointment = (await res.json()).appointment_id;
  }
  await api.dispose();
  const [one, two, three] = patients;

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
  const admin = await open(users.admin, stack.codeA, '/op-queue-management');
  const doctorA = await open(users.doctorA, stack.codeA, '/doctor-prescription');
  const doctorB = await open(users.doctorB, stack.codeA, '/doctor-prescription');
  const otherHospital = await open(users.adminB, stack.codeB, '/doctor-prescription');
  const secondTab = await doctorA.context.newPage();
  await secondTab.goto('/doctor-prescription');

  // unsaved work on the doctor's screen, and a marker that a page reload would wipe
  await doctorA.page.getByPlaceholder(DIAGNOSIS).fill('Unsaved note in progress');
  for (const p of [doctorA.page, doctorB.page, secondTab]) await p.evaluate(() => { window.notReloaded = true; });

  const call = async (patient) => {
    await admin.page.getByPlaceholder('Search by name, UHID or phone...').fill(patient.name);
    await admin.page.getByRole('button', { name: 'Call Patient' }).first().click();
    await expect(admin.page.getByText(/moved to In Consultation/).first()).toBeVisible();
    return Date.now();
  };
  const timings = [];
  const appears = async (page, patient, since, who) => {
    await expect(queueOf(page).getByText(patient.name).first()).toBeVisible({ timeout: 15000 });
    timings.push(`${who}: ${((Date.now() - since) / 1000).toFixed(1)} s`);
  };

  let started = await call(one);
  await appears(doctorA.page, one, started, 'doctor A');
  await appears(secondTab, one, started, "doctor A's second tab");
  await expect(doctorA.page.getByPlaceholder(DIAGNOSIS)).toHaveValue('Unsaved note in progress');

  // a second consultation, for the other doctor, while the first is running
  started = await call(two);
  await appears(doctorB.page, two, started, 'doctor B');
  await expect(queueOf(doctorA.page).getByText(two.name)).toHaveCount(0);

  // the same update sent again, several at once, must not list anyone twice
  const again = await Promise.all([1, 2, 3].map(() => admin.page.request.put(`/api/appointments/${one.appointment}`, { data: { status: 'in_consultation' } })));
  for (const res of again) expect(res.status()).toBeLessThan(500);
  await doctorA.page.waitForTimeout(6000);
  await expect(queueOf(doctorA.page).getByText(one.name)).toHaveCount(1);

  // the doctor's connection drops, the queue moves on, the connection returns
  await doctorA.context.setOffline(true);
  expect((await admin.page.request.put(`/api/appointments/${one.appointment}`, { data: { status: 'completed' } })).status()).toBe(200);
  expect((await admin.page.request.put(`/api/appointments/${three.appointment}`, { data: { status: 'in_consultation' } })).status()).toBe(200);
  await doctorA.page.waitForTimeout(6000);
  await doctorA.context.setOffline(false);
  await appears(doctorA.page, three, Date.now(), 'doctor A after reconnecting');
  await expect(queueOf(doctorA.page).getByText(one.name)).toHaveCount(0);

  await expect(doctorA.page.getByPlaceholder(DIAGNOSIS)).toHaveValue('Unsaved note in progress');
  for (const p of [doctorA.page, doctorB.page, secondTab]) expect(await p.evaluate(() => window.notReloaded), 'page was not reloaded').toBe(true);

  // what each browser was ever sent, not only what it displayed
  const sent = (who) => who.received.join('\n');
  expect(sent(doctorA)).not.toContain(two.name);
  for (const p of [one, three]) expect(sent(doctorB)).not.toContain(p.name);
  for (const p of patients) expect(sent(otherHospital)).not.toContain(p.name);

  info.annotations.push({ type: 'time to appear', description: timings.join('; ') });
  console.log('time to appear -', timings.join('; '));
  for (const who of [admin, doctorA, doctorB, otherHospital]) await who.context.close();
});
