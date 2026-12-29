// Optional headed-equivalent Chromium automation; requires Playwright and Chromium.
// No install is performed by this script. All outbound requests are blocked.
// With a system browser, playwright-core alone is sufficient.
let driver;
try { driver = require.resolve('playwright'); }
catch { driver = require.resolve('playwright-core'); }
const { chromium } = require(driver);
const assert = require('node:assert/strict');
(async () => {
  const { createServer } = await import('../server.mjs');
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port;
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

    let external = 0;
    let submissions = 0;
    let failMedia = true;
    await page.route('**/*', route => {
      if (new URL(route.request().url()).origin !== url) {
        external++;
        return route.abort();
      }
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/generations' && route.request().method() === 'POST') submissions++;
      if (path === '/mock-preview.webm' && failMedia) return route.abort();
      return route.continue();
    });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.getByText('Offline mock', { exact: true }).waitFor();
    assert.equal(await page.locator('.sample').count(), 5);
    assert.equal(await page.locator('#submit').isDisabled(), true);
    await page.getByRole('button', { name: /Delay/ }).focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#announcement').inputValue(), 'Route 6 buses are running about 15 minutes late due to traffic.');
    assert.equal(await page.getByRole('button', { name: /Delay/ }).getAttribute('aria-pressed'), 'true');
    await page.getByRole('button', { name: 'Load offline preview' }).click();
    await page.getByRole('alert').waitFor();
    failMedia = false;
    await page.getByRole('button', { name: /Reload this video/ }).focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement === document.querySelector('video'));
    assert.equal(submissions, 1);
    await page.getByText('Offline test clip — no ASL signing is shown.').waitFor();
    await page.locator('video').evaluate(video => video.play());
    await page.waitForFunction(() => document.querySelector('video').currentTime > 0);
    assert.equal(await page.locator('video').evaluate(v => v.videoWidth), 480);
    assert.match(await page.locator('#transcript').innerText(), /Route 6/);
    if (process.env.IRIS_SCREENSHOT) await page.screenshot({ path: process.env.IRIS_SCREENSHOT, fullPage: true });
    await page.setViewportSize({ width: 375, height: 812 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const custom = '<img src=x onerror=alert(1)> test';
    await page.locator('#announcement').fill(custom);
    assert.equal(await page.getByRole('button', { name: /Delay/ }).getAttribute('aria-pressed'), 'false');
    await page.locator('#submit').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'result-title');
    assert.equal(await page.locator('#result-title').evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= innerHeight;
    }), true);
    await page.getByText('Offline test clip — no ASL signing is shown.').waitFor();
    assert.equal(await page.locator('#transcript').innerText(), custom);
    assert.equal(await page.locator('#transcript img').count(), 0);
    assert.equal(submissions, 2);
    await page.locator('video').evaluate(video => video.play());
    await page.waitForFunction(() => document.querySelector('video').currentTime > 0);
    if (process.env.IRIS_MOBILE_SCREENSHOT) await page.screenshot({ path: process.env.IRIS_MOBILE_SCREENSHOT, fullPage: true });
    for (const width of [320, 375, 760, 768, 1024, 1280]) {
      await page.setViewportSize({ width, height: 812 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.equal(overflow, 0, 'Horizontal overflow at ' + width + 'px');
    }
    assert.equal(external, 0);
    assert.deepEqual(errors, []);
    console.log('PASS: 5 samples, keyboard selection, selection/custom text, job completion, media failure and reload, WebM playback, mobile keyboard focus and six viewport widths, inert HTML, no external requests or page errors.');
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
