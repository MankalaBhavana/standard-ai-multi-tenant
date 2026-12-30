// Shared by every spec: the running stack's details, sign-in, and capture of the browser's own log.
const base = require('@playwright/test');
const stack = require('../output/stack.json');

const test = base.test.extend({
  // Every page records console errors, script crashes and failed requests; the log is attached to the report.
  // A script crash or a server error fails the test even when the screen looked right.
  log: [async ({ context }, use, info) => {
    const entries = [];
    const fatal = [];
    context.on('page', (page) => watch(page));
    const watch = (page) => {
      page.on('console', (m) => ['error', 'warning'].includes(m.type()) && entries.push(`console ${m.type()}: ${m.text()}`));
      page.on('pageerror', (e) => { entries.push(`page error: ${e.message}`); fatal.push(`page error: ${e.message}`); });
      page.on('response', (r) => {
        if (r.status() < 400) return;
        const line = `${r.status()} ${r.request().method()} ${r.url()}`;
        entries.push(line);
        if (r.status() >= 500) fatal.push(line);
      });
    };
    context.pages().forEach(watch);
    await use(entries);
    await info.attach('browser-log', { body: entries.join('\n') || '(no errors)', contentType: 'text/plain' });
    base.expect.soft(fatal, 'script crashes and server errors').toEqual([]);
  }, { auto: true }],
});

async function signIn(page, username, code = stack.codeA, password = stack.password) {
  await page.goto('/login');
  await page.fill('#login-username', username);
  await page.fill('#login-hospital', code);
  await page.fill('#login-password', password);
  await page.click('button[type=submit]');
}

async function signedIn(page, username, code) {
  await signIn(page, username, code);
  await base.expect(page).toHaveURL(/\/dashboard/);
}

const users = {
  admin: `boss_a_${stack.tag}`,
  adminB: `boss_b_${stack.tag}`,
  front: `front_${stack.tag}`,
  doctorA: `doc_a_${stack.tag}`,
  doctorB: `doc_b_${stack.tag}`,
};

module.exports = { test, expect: base.expect, stack, users, signIn, signedIn };

// Records a test needs before it starts are created through the API (the screens for them are tested elsewhere).
// Signing in ends that user's other sessions, so do this before signing in on a page.
async function apiSession(username, code = stack.codeA) {
  const { request } = require('@playwright/test');
  const api = await request.newContext({ baseURL: stack.apiUrl, extraHTTPHeaders: { 'X-Hospital-Code': code } });
  const res = await api.post('/api/auth/login', { data: { username, password: stack.password } });
  base.expect(res.status(), `API sign-in of ${username}`).toBe(200);
  return api;
}

// A new patient whose name is unique to this run (letters only, as the forms require).
async function newPatient(prefix, username = users.admin) {
  const unique = String(Date.now()).slice(-8);
  const name = prefix + [...unique].map((d) => 'abcdefghij'[d]).join('');
  const api = await apiSession(username);
  const res = await api.post('/api/patients', { data: { name, last_name: 'Tester', phone: '97' + unique, gender: 'Male', age: 40 } });
  base.expect(res.status(), 'patient registration').toBe(200);
  const uhid = (await res.json()).patient_id;
  await api.dispose();
  return { name, uhid };
}

module.exports.apiSession = apiSession;
module.exports.newPatient = newPatient;
