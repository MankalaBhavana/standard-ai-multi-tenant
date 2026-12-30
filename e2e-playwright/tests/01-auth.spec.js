const { test, expect, stack, users, signIn, signedIn } = require('./fixtures');

const signOut = async (page) => {
  await page.getByRole('button', { name: /sign out/i }).first().click();
  await page.getByRole('button', { name: /^(sign out|log ?out|yes)/i }).last().click();
};

test.describe('sign-in, sign-out and session', () => {
  test('signs in, survives a reload and signs out', async ({ page }) => {
    await signedIn(page, users.admin);
    await page.reload();
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByText('Quick Actions')).toBeVisible();
    await signOut(page);
    await expect(page.locator('#login-username')).toBeVisible();
    await page.goto('/patients');
    await expect(page.locator('#login-username')).toBeVisible();
  });

  for (const [title, user, code, password] of [
    ['a wrong password', users.admin, stack.codeA, 'wrong-password'],
    ['an unknown hospital code', users.admin, 'no-such-hospital', stack.password],
    ['a user of another hospital', users.admin, stack.codeB, stack.password],
  ]) {
    test(`refuses ${title}`, async ({ page }) => {
      await signIn(page, user, code, password);
      await expect(page.getByText(/invalid|incorrect|not found|no hospital|unknown/i).first()).toBeVisible();
      await expect(page).toHaveURL(/\/login/);
    });
  }

  test('does not submit empty fields', async ({ page }) => {
    await page.goto('/login');
    await page.click('button[type=submit]');
    await expect(page).toHaveURL(/\/login/);
    await expect(page.locator('#login-username')).toBeVisible();
  });

  test('a second sign-in ends the first session', async ({ browser }) => {
    const first = await (await browser.newContext()).newPage();
    const second = await (await browser.newContext()).newPage();
    await signedIn(first, users.front);
    await signedIn(second, users.front);
    await first.goto('/patients');
    await expect(first.locator('#login-username')).toBeVisible();
    await first.context().close();
    await second.context().close();
  });
});

test.describe('role-based navigation', () => {
  const allowed = ['Patient Registration', 'Employee Management'];

  test('the administrator sees front office and administration pages', async ({ page }) => {
    await signedIn(page, users.admin);
    for (const name of allowed) await expect(page.getByText(name, { exact: true }).first()).toBeAttached();
  });

  test('a view-only login is not offered registration or administration', async ({ page }) => {
    await signedIn(page, users.front);
    for (const name of allowed) await expect(page.locator('aside, nav').getByText(name, { exact: true })).toHaveCount(0);
  });

  for (const path of ['/employees', '/add', '/billing-patient-bills']) {
    test(`a view-only login opening ${path} by address cannot use it`, async ({ page }) => {
      await signedIn(page, users.front);
      await page.goto(path);
      await expect(page.getByRole('button', { name: /register patient|add new employee|record advance/i })).toHaveCount(0);
    });
  }
});
