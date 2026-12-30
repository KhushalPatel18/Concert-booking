const { once } = require('node:events');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

process.env.NODE_ENV = 'test';
process.env.ENABLE_TEST_RESET = 'false';
process.env.SESSION_SECRET = crypto.randomBytes(32).toString('hex');
const { createTestDatabase } = require('./test-database');

async function launchBrowser() {
  const errors = [];
  for (const channel of ['chrome', 'msedge', undefined]) {
    try {
      return await chromium.launch({ channel, headless: true });
    } catch (error) {
      errors.push(error.message.split('\n')[0]);
    }
  }
  throw new Error('Install Chromium with npx playwright install chromium. ' + errors.join('\n'));
}

async function main() {
  if (!fs.existsSync(path.resolve(__dirname, '../client/dist/index.html'))) {
    throw new Error('Run npm run build before testing the browser.');
  }
  const db = await createTestDatabase();
  const app = require('../server/index');
  const server = app.listen(0, '127.0.0.1');
  let browser;
  try {
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    const reset = await fetch(base + '/api/reset', { method: 'POST' });
    assert.equal(reset.status, 404);
    browser = await launchBrowser();
    const errors = [];
    const button = (page, name) => page.getByRole('button', { name, exact: true });

    async function createCustomer(name, width) {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      page.on('pageerror', (err) => errors.push(err.message));
      await page.goto(base);
      await page.locator('.seat--available').first().waitFor();
      assert.equal(await page.locator('.seat').count(), 500);
      if (width === 390) {
        await page.locator('button[aria-label^="Row A seat 2,"]').click();
        await button(page, 'Log in to hold seats').click();
        await page.getByRole('heading', { name: 'Welcome back' }).waitFor();
      }
      await button(page, 'Sign up').click();
      await page.getByLabel('Full name').fill(name);
      await page.getByLabel('Email address').fill(crypto.randomUUID() + '@example.test');
      const password = crypto.randomUUID();
      await page.getByLabel('Password', { exact: true }).fill(password);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (process.env.BROWSER_SCREENSHOTS) {
        await page.screenshot({ path: path.join(process.env.BROWSER_SCREENSHOTS, 'signup-' + width + '.png') });
      }
      await button(page, 'Create account').click();
      await page.getByText('Account created. Log in to continue.').waitFor();
      await page.getByLabel('Password', { exact: true }).fill(password);
      await button(page, 'Log in').click();
      await button(page, name).waitFor();
      assert.ok((await context.cookies()).some((cookie) => cookie.name === 'concert' && cookie.httpOnly));
      return page;
    }

    const first = await createCustomer('Alex Chen', 1366);
    const second = await createCustomer('Maya Patel', 390);
    console.log('PASS guest browsing, signup, login, desktop and mobile accounts');

    async function select(page, number) {
      const seat = page.locator(`button[aria-label^="Row A seat ${number},"]`);
      await seat.waitFor();
      if (number === 2) assert.equal(await seat.getAttribute('aria-pressed'), 'true');
      else await seat.click();
      await button(page, 'Hold seats').click();
      await button(page, 'Pay now').waitFor();
    }
    await Promise.all([select(first, 1), select(second, 2)]);
    await first.reload();
    await button(first, 'Pay now').waitFor();
    await first.locator('.seat--held-other').waitFor();
    await second.locator('.seat--held-other').waitFor();
    for (const page of [first, second]) {
      assert.equal(await page.locator('.seat--mine').count(), 1);
      await button(page, 'Pay now').click();
      await page.getByText('Tickets confirmed').waitFor();
    }
    console.log('PASS independent simultaneous holds, SSE and mock payments');

    async function tickets(page, name, seat) {
      await button(page, name).click();
      await button(page, 'My Tickets').click();
      await page.locator('.ticket-card__seats').waitFor();
      assert.deepEqual(await page.locator('.ticket-card__seats').allTextContents(), ['Seats: ' + seat]);
      await page.reload();
      await page.locator('.ticket-card__seats').waitFor();
      assert.deepEqual(await page.locator('.ticket-card__seats').allTextContents(), ['Seats: ' + seat]);
      await button(page, name).waitFor();
    }
    await tickets(first, 'Alex Chen', 'A1');
    await tickets(second, 'Maya Patel', 'A2');
    const otherTab = await first.context().newPage();
    await otherTab.goto(base + '/tickets');
    await otherTab.locator('.ticket-card').waitFor();
    await button(first, 'Alex Chen').click();
    await button(first, 'Logout').click();
    for (const page of [first, otherTab]) {
      await button(page, 'Log in').waitFor();
      assert.equal(await page.locator('.ticket-card').count(), 0);
      assert.ok(!(await page.locator('body').innerText()).includes('Alex Chen'));
    }
    await first.reload();
    await button(first, 'Log in').waitFor();
    await button(second, 'Maya Patel').waitFor();
    assert.equal(await second.locator('.ticket-card').count(), 1);
    assert.deepEqual(errors, []);
    console.log('PASS private My Tickets, refresh, logout in two tabs and separate session preserved');
  } finally {
    if (browser) await browser.close();
    require('../server/services/events').closeAllEvents();
    server.close();
    server.closeAllConnections();
    await db.cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
