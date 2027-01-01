const { once } = require('node:events');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const polling = process.argv.includes('--polling');
process.env.NODE_ENV = 'test';
if (polling) {
  process.env.ENCORE_SERVERLESS = '1';
  process.env.DEBUG = '';
}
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
  // Import promote-admin only after createTestDatabase configures the isolated test schema URL.
  const { promote } = require('./promote-admin');
  // Model the static host separately from the API function.
  const express = require('express');
  const app = polling ? express() : require('../server/index');
  if (polling) {
    const dist = path.resolve(__dirname, '../client/dist');
    app.use(require('../api/handler'));
    app.use(express.static(dist));
    app.get('*', (req, res) => res.sendFile(path.join(dist, 'index.html')));
  }
  const server = app.listen(0, '127.0.0.1');
  let browser;
  try {
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    const missing = await fetch(base + '/api/unknown');
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error.code, 'NOT_FOUND');
    console.log('Testing ' + (polling ? 'function polling' : 'persistent SSE'));
    const reset = await fetch(base + '/api/reset', { method: 'POST' });
    assert.equal(reset.status, 404);
    browser = await launchBrowser();
    const errors = [];
    const button = (scope, name) => scope.getByRole('button', { name, exact: true });

    async function createCustomer(name, width, pickGuestSeat = false) {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      if (polling) {
        page.on('request', (req) => {
          if (req.resourceType() === 'eventsource') errors.push('Unexpected EventSource');
        });
      }
      page.on('pageerror', (err) => errors.push(err.message));
      await page.goto(base);
      await page.getByText('Aurora Pulse: Live in Concert').first().waitFor();
      assert.ok((await page.locator('.concert-card').count()) >= 6);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

      // Navigate into Aurora Pulse concert detail page via its event card.
      await page.getByRole('button', { name: 'View Aurora Pulse: Live in Concert' }).first().click();
      await page.locator('.seat--available').first().waitFor();
      assert.equal(await page.locator('.seat').count(), 500);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

      if (pickGuestSeat) {
        await page.locator('button[aria-label^="Row A seat 2,"]').click();
        await button(page.locator('.booking-sidebar'), 'Log in to hold seats').click();
        await page.getByRole('heading', { name: 'Welcome back' }).waitFor();
        await button(page.locator('.auth-card'), 'Sign up').click();
      } else {
        await button(page.locator('header'), 'Sign up').click();
      }

      const email = crypto.randomUUID() + '@example.test';
      const password = crypto.randomUUID();
      await page.getByLabel('Full name').fill(name);
      await page.getByLabel('Email address').fill(email);
      await page.getByLabel('Password', { exact: true }).fill(password);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await button(page.locator('form'), 'Create account').click();
      await page.getByText('Account created. Log in to continue.').waitFor();
      await page.getByLabel('Password', { exact: true }).fill(password);
      await button(page.locator('form'), 'Log in').click();
      await button(page.locator('header'), name).waitFor();
      assert.ok((await context.cookies()).some((cookie) => cookie.name === 'concert' && cookie.httpOnly));
      return { page, email, password };
    }

    const first = await createCustomer('Alex Chen', 1366, false);
    const second = await createCustomer('Maya Patel', 360, true);
    console.log('PASS discovery homepage, guest selection preservation, signup & login (desktop + 360px mobile)');

    // Test search/filter on homepage in a fresh guest context.
    const guestCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const guestPage = await guestCtx.newPage();
    await guestPage.goto(base);
    await guestPage.getByLabel('Filter by city').selectOption('Bengaluru');
    await guestPage.getByText('Monsoon Ragas').first().waitFor();
    await guestCtx.close();

    // Simultaneous hold & checkout flow on Aurora Pulse.
    async function holdSeat(page, number) {
      const seat = page.locator(`button[aria-label^="Row A seat ${number},"]`);
      await seat.waitFor();
      if (number === 2) assert.equal(await seat.getAttribute('aria-pressed'), 'true');
      else await seat.click();
      await button(page.locator('.booking-sidebar'), 'Hold seats').click();
      await button(page.locator('.booking-sidebar'), 'Pay now (simulated)').waitFor();
    }
    await Promise.all([holdSeat(first.page, 1), holdSeat(second.page, 2)]);
    await first.page.reload();
    await button(first.page.locator('.booking-sidebar'), 'Pay now (simulated)').waitFor();
    await first.page.locator('.seat--held-other').waitFor();
    await second.page.locator('.seat--held-other').waitFor();

    if (polling) {
      const update = await first.page.waitForResponse((r) =>
        r.url().endsWith('/seats') && r.status() === 304, { timeout: 10000 });
      assert.equal(update.headers()['x-seat-updates'], 'poll');
      // Simulate visibility events deterministically in headless Chromium.
      let hiddenPolls = 0;
      const count = (request) => {
        if (request.url().endsWith('/seats')) hiddenPolls++;
      };
      await first.page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      first.page.on('request', count);
      await first.page.waitForTimeout(4500);
      first.page.off('request', count);
      assert.equal(hiddenPolls, 0);
      const resumed = first.page.waitForResponse((r) => r.url().endsWith('/seats'), { timeout: 3000 });
      await first.page.evaluate(() => {
        delete document.visibilityState;
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('focus'));
      });
      await resumed;
      console.log('PASS conditional polling without EventSource, pause when hidden and immediate resume');
    }

    // Simulate payment failure then retry on Alex's session.
    await first.page.getByLabel('Simulate payment failure').check();
    await button(first.page.locator('.booking-sidebar'), 'Pay now (simulated)').click();
    await first.page.getByText('Simulated payment was declined').waitFor();
    await first.page.getByLabel('Simulate payment failure').uncheck();
    await button(first.page.locator('.booking-sidebar'), 'Pay now (simulated)').click();
    await first.page.getByRole('heading', { name: 'Booking confirmed' }).waitFor();

    await button(second.page.locator('.booking-sidebar'), 'Pay now (simulated)').click();
    await second.page.getByRole('heading', { name: 'Booking confirmed' }).waitFor();
    console.log('PASS simultaneous holds, live availability, reload, simulated payment failure + retry');

    async function verifyTickets(page, name, seat) {
      await button(page.locator('header'), name).click();
      await button(page.locator('.account-dropdown'), 'My Tickets').click();
      await page.locator('.digital-ticket__seat').waitFor();
      assert.ok((await page.locator('.digital-ticket__seat').first().innerText()).includes(`Seat ${seat}`));
      await page.reload();
      await page.locator('.digital-ticket__seat').waitFor();
      const code = await page.locator('.digital-ticket__code').first().innerText();
      assert.ok(code.startsWith('TKT-'));
      const downloadReady = page.waitForEvent('download');
      await button(page, 'Download ticket').click();
      const download = await downloadReady;
      assert.match(download.suggestedFilename(), /^encore-ticket-.*\.html$/);
      const html = await fs.promises.readFile(await download.path(), 'utf8');
      assert.ok(html.includes(code) && html.includes(seat));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await button(page.locator('header'), name).waitFor();
    }
    await verifyTickets(first.page, 'Alex Chen', 'A1');
    await verifyTickets(second.page, 'Maya Patel', 'A2');

    // Customer cannot open /admin.
    await first.page.goto(base + '/admin');
    await first.page.getByText('Administrator access required').waitFor();

    // Cross-tab logout clears Alex's private tickets while leaving Maya intact.
    const otherTab = await first.page.context().newPage();
    await otherTab.goto(base + '/tickets');
    await otherTab.locator('.ticket-booking-card').waitFor();
    await button(first.page.locator('header'), 'Alex Chen').click();
    await button(first.page.locator('.account-dropdown'), 'Logout').click();
    for (const page of [first.page, otherTab]) {
      await button(page.locator('header'), 'Log in').waitFor();
      assert.equal(await page.locator('.ticket-booking-card').count(), 0);
    }
    await button(second.page.locator('header'), 'Maya Patel').waitFor();
    assert.equal(await second.page.locator('.ticket-booking-card').count(), 1);
    console.log('PASS private My Tickets, ticket downloads, refresh, RBAC denial, cross-tab logout');

    // Admin dashboard flow in browser.
    const { rows: [userRow] } = await db.pool.query('SELECT id FROM users WHERE email = $1', [first.email.toLowerCase()]);
    await promote(userRow.id);
    await first.page.goto(base + '/login');
    await first.page.getByLabel('Email address').fill(first.email);
    await first.page.getByLabel('Password', { exact: true }).fill(first.password);
    await button(first.page.locator('form'), 'Log in').click();
    await button(first.page.locator('header'), 'Alex Chen').waitFor();
    await button(first.page.locator('header'), 'Admin').click();
    await first.page.getByRole('heading', { name: 'Admin Dashboard' }).waitFor();
    await first.page.reload();
    await first.page.getByText('Simulated revenue').first().waitFor();

    await first.page.getByRole('tab', { name: 'Bookings' }).click();
    await first.page.locator('.admin-table').getByText('Alex Chen').waitFor();
    await first.page.getByLabel('Search bookings').fill('Maya');
    await first.page.locator('.admin-table').getByText('Maya Patel').waitFor();

    await first.page.getByRole('tab', { name: 'Venues' }).click();
    await first.page.getByLabel('Venue name').fill('Browser Test Hall');
    await first.page.getByLabel('City').fill('Jaipur');
    await first.page.getByLabel('Address').fill('45 Heritage Avenue, Jaipur');
    await button(first.page.locator('.admin-form'), 'Create venue').click();
    await first.page.locator('.admin-table').getByText('Browser Test Hall').waitFor();

    assert.deepEqual(errors, []);
    console.log('PASS admin dashboard overview, venue creation and bookings search/filter flow');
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
