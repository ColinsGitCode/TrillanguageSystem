const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { resetServerState } = require('./fixtures/resetServerState');
const { enqueueAndWait } = require('./fixtures/cardSelection');

// Every page is served with a nonce-based Content-Security-Policy. Blocked
// scripts would already fail the other suites; this one also catches a blocked
// image, audio clip or request that would otherwise go unnoticed.
const title = 'page policy fixture';

function silentWav() {
  const samples = 800;
  const bytes = Buffer.alloc(44 + samples * 2);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(36 + samples * 2, 4); bytes.write('WAVE', 8);
  bytes.write('fmt ', 12); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40);
  return bytes;
}

const violations = (page) => page.evaluate(() => window.__policyViolations);

test.beforeEach(async ({ page, request }) => {
  await resetServerState(request);
  await page.addInitScript(() => {
    window.__policyViolations = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      window.__policyViolations.push(`${event.effectiveDirective} ${event.blockedURI}`);
    });
  });
});

test('every page carries a fresh nonce policy and loads without a blocked resource', async ({ page }) => {
  const nonces = new Set();
  for (const route of ['/', '/learn', '/learn/plan', '/learn/history', '/textbooks', '/knowledge', '/dictionary', '/practice']) {
    const response = await page.goto(route, { waitUntil: 'networkidle' });
    const policy = response.headers()['content-security-policy'] || '';
    expect(policy, route).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+'/u);
    expect(policy, route).toContain("frame-ancestors 'self'");
    nonces.add(/'nonce-([^']+)'/u.exec(policy)[1]);
    await expect(page.locator('main').first(), route).toBeVisible();
    expect(await violations(page), route).toEqual([]);
  }
  expect(nonces.size).toBe(8);
});

test('card audio from Blob URLs and the OCR image preview stay allowed', async ({ page, request }) => {
  await enqueueAndWait(request, title, 'trilingual');
  await page.route(/\/api\/folders\/[^/]+\/files\/[^/]+\.(mp3|wav)$/u, (route) => (
    route.fulfill({ status: 200, contentType: 'audio/wav', body: silentWav() })
  ));
  await page.goto('/');
  await page.getByTestId('react-file-list').locator('button').filter({ hasText: title }).click();
  const button = page.getByTestId('react-card-content').locator('.audio-btn').first();
  await expect(button).toBeVisible();
  await button.hover();
  await page.waitForTimeout(300);
  await button.click();
  await expect(button).toHaveClass(/is-playing/u);
  await page.keyboard.press('Escape');

  await page.getByTestId('factory-composer-trigger').click();
  await page.getByTestId('react-image-input').setInputFiles(path.resolve(__dirname, 'fixtures/ocr-sample.png'));
  const preview = page.getByAltText('待识别的图片');
  await expect(preview).toBeVisible();
  expect(await preview.evaluate((image) => image.complete && image.naturalWidth > 0)).toBe(true);
  expect(await violations(page)).toEqual([]);
});
