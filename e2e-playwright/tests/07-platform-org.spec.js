// Platform Admin console and Group Console (/org).
const { test, expect, stack } = require('./fixtures');

test.describe('platform admin console', () => {
  test('refuses wrong platform admin credentials', async ({ page }) => {
    await page.goto('/platform-admin');
    await page.fill('#login-username', stack.platformUser);
    await page.fill('#login-password', 'wrong-platform-pass');
    await page.click('button[type=submit]');
    await expect(page.getByText(/invalid|incorrect|failed/i).first()).toBeVisible();
    await expect(page).toHaveURL(/\/platform-admin/);
  });

  test('signs in, navigates all tabs and signs out', async ({ page }) => {
    await page.goto('/platform-admin');
    await page.fill('#login-username', stack.platformUser);
    await page.fill('#login-password', stack.platformPassword);
    await page.click('button[type=submit]');
    await expect(page.getByRole('tablist', { name: /Platform administration navigation/i })).toBeVisible();

    for (const tabName of ['Hospitals', 'Organizations', 'Data isolation', 'Platform admins', 'Audit log', 'Dashboard']) {
      await page.getByRole('tab', { name: tabName, exact: false }).click();
      await expect(page.locator('main')).toBeVisible();
    }

    await page.getByRole('tab', { name: 'Hospitals', exact: false }).click();
    await expect(page.getByText(stack.codeA).first()).toBeVisible();
    await expect(page.getByText(stack.codeB).first()).toBeVisible();

    // Sign out
    await page.getByRole('button', { name: /sign out|log ?out/i }).first().click();
    await expect(page.locator('#login-username')).toBeVisible();
  });
});

test.describe('group console (/org)', () => {
  test('renders the group console login and refuses bad credentials', async ({ page }) => {
    await page.goto('/org');
    await expect(page.locator('#login-username')).toBeVisible();
    await page.fill('#login-username', 'no-such-org-admin');
    await page.fill('#login-password', 'wrong-pass');
    await page.click('button[type=submit]');
    await expect(page.getByText(/invalid|incorrect|failed/i).first()).toBeVisible();
  });

  test('signs into group console, views both hospitals and opens one', async ({ page }) => {
    const { request: pwRequest } = require('@playwright/test');
    const unique = String(Date.now()).slice(-6);
    const orgCode = `org-${unique}`;
    const orgUser = `orgadmin_${unique}`;
    const orgPass = 'OrgAdmin@12345';

    // Set up organization, link both hospitals, and create an org admin via Platform Admin API
    const platApi = await pwRequest.newContext({ baseURL: stack.apiUrl });
    const loginRes = await platApi.post('/api/platform/auth/login', {
      data: { username: stack.platformUser, password: stack.platformPassword },
    });
    expect(loginRes.status(), 'platform api login').toBe(200);

    const hospRes = await platApi.get('/api/platform/hospitals');
    expect(hospRes.status()).toBe(200);
    const hospitals = (await hospRes.json()).hospitals || [];
    const hospA = hospitals.find((h) => h.code === stack.codeA);
    const hospB = hospitals.find((h) => h.code === stack.codeB);
    expect(hospA && hospB, 'both test hospitals exist').toBeTruthy();

    const orgRes = await platApi.post('/api/platform/organizations', {
      data: { code: orgCode, name: `Group ${unique}` },
    });
    expect(orgRes.status(), 'create organization').toBe(200);
    const orgId = (await orgRes.json()).organization.id;

    expect((await platApi.post(`/api/platform/organizations/${orgId}/hospitals`, { data: { hospital_code: stack.codeA } })).status()).toBe(200);
    expect((await platApi.post(`/api/platform/organizations/${orgId}/hospitals`, { data: { hospital_code: stack.codeB } })).status()).toBe(200);

    const admRes = await platApi.post(`/api/platform/organizations/${orgId}/admins`, {
      data: { username: orgUser, password: orgPass, full_name: 'Group Admin', hospital_ids: [hospA.id, hospB.id] },
    });
    expect(admRes.status(), 'create org admin').toBe(200);
    await platApi.dispose();

    // Sign into Group Console in the browser
    await page.goto('/org');
    await page.fill('#login-username', orgUser);
    await page.fill('#login-password', orgPass);
    await page.click('button[type=submit]');
    await expect(page.getByRole('tablist', { name: /Group console navigation/i })).toBeVisible();
    await expect(page.getByText(new RegExp(`Group ${unique}`, 'i')).first()).toBeVisible();

    await page.getByRole('tab', { name: /Hospitals/i }).click();
    await expect(page.locator('#your-hospitals')).toBeVisible();
    await expect(page.locator('#your-hospitals').getByText(new RegExp(hospA.name, 'i')).first()).toBeVisible();
    await expect(page.locator('#your-hospitals').getByText(new RegExp(hospB.name, 'i')).first()).toBeVisible();

    await page.getByRole('tab', { name: /Report/i }).click();
    await expect(page.locator('#consolidated-report')).toBeVisible();

    // Open Hospital A directly from the Group Console
    await page.getByRole('tab', { name: /Hospitals/i }).click();
    await page.locator('#your-hospitals').getByRole('button', { name: /open/i }).first().click();
    await expect(page).toHaveURL(/\/dashboard/);
  });
});
