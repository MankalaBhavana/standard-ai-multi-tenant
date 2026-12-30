// Developer helper: node peek.js <user> <path> [click-text ...] ; prints the accessibility tree of the main area.
const { chromium } = require('@playwright/test');
const d = require('./output/stack.json');
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const [user, path, ...clicks] = process.argv.slice(2);
  await page.goto(d.baseUrl + '/login');
  await page.fill('#login-username', `${user}_${d.tag}`);
  await page.fill('#login-hospital', d.codeA);
  await page.fill('#login-password', d.password);
  await page.click('button[type=submit]');
  await page.waitForURL(/dashboard/);
  await page.goto(d.baseUrl + path);
  await page.waitForTimeout(1500);
  for (const c of clicks) { await page.locator('main').getByText(c).filter({ visible: true }).last().click(); await page.waitForTimeout(1200); }
  const tree = await page.locator('main').first().ariaSnapshot().catch(() => page.locator('body').ariaSnapshot());
  console.log(tree.split('\n').filter((l) => !/checkbox|option "/.test(l)).slice(0, 90).map((l) => l.slice(0, 150)).join('\n'));
  await browser.close();
})();
