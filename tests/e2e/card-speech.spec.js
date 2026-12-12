const { test, expect } = require('@playwright/test');
const { resetServerState } = require('./fixtures/resetServerState');
const { enqueueAndWait, selectVisibleText } = require('./fixtures/cardSelection');

const title = 'speech ownership fixture';
const summaryVoice = page => page.locator('.card-summary-voice.lang-en');
const selectionVoice = page => page.locator('.csa-tts-action');
const example = page => page.getByTestId('react-card-content').locator('.audio-btn').first();

test.beforeEach(async ({ page, request }) => {
  await resetServerState(request);
  await enqueueAndWait(request, title, 'trilingual');
  page.on('pageerror', error => { throw error; });
  await page.route('**/api/tts/selection/prewarm', route => route.fulfill({ status: 202 }));
  await page.route('**/api/tts/selection', route => route.fulfill({
    json: { enabled: true, languages: ['ja', 'en'], speeds: [0.8, 1, 1.2], maxChars: 300 },
  }));
  await page.addInitScript(() => {
    const speech = window.speechFixture = { generated: [], players: [], revoked: [] };
    const fetch = window.fetch.bind(window);
    window.fetch = async (input, options) => {
      if (input !== '/api/tts/selection' || options?.method !== 'POST') return fetch(input, options);
      // A late provider response may arrive even after the client aborted.
      const pending = Promise.withResolvers();
      speech.generated.push({ signal: options.signal, finish: pending.resolve });
      await pending.promise;
      return new Response('voice', { headers: { 'Content-Type': 'audio/mpeg' } });
    };
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = url => { speech.revoked.push(url); revoke(url); };
    window.Audio = class extends EventTarget {
      constructor(src) { super(); this.src = src; this.paused = true; }
      play() {
        speech.players.push(this);
        this.paused = false;
        if (speech.holdPlay) {
          speech.holdPlay = false;
          const gate = Promise.withResolvers();
          speech.completePlay = gate.resolve;
          return gate.promise;
        }
        return Promise.resolve();
      }
      pause() { this.paused = true; }
      load() {}
      removeAttribute() {}
    };
  });
  await page.goto('/');
  await page.getByTestId('react-file-list').getByRole('button').filter({ hasText: title }).click();
  await expect(summaryVoice(page)).toBeVisible();
  await expect(example(page)).toBeVisible();
});

async function synthesize(page, button, holdPlay = false) {
  await button.click();
  await page.evaluate(hold => {
    window.speechFixture.holdPlay = hold;
    window.speechFixture.generated[0].finish();
  }, holdPlay);
  await expect.poll(() => page.evaluate(() => window.speechFixture.players.length)).toBe(1);
}

test('a later example owns playback even when an older summary synthesis finishes last', async ({ page }) => {
  await summaryVoice(page).click();
  await expect(summaryVoice(page)).toHaveAttribute('aria-busy', 'true');
  await example(page).click();
  const aborted = await page.evaluate(() => {
    const first = window.speechFixture.generated[0];
    first.finish();
    return first.signal.aborted;
  });
  await expect(summaryVoice(page)).toHaveAttribute('aria-busy', 'false');
  await expect(example(page)).toHaveClass(/is-playing/u);
  expect(aborted).toBe(true);
  expect(await page.evaluate(() => window.speechFixture.players.length)).toBe(1);
});

test('an interrupted play promise cannot restore a stopped summary or leak its audio URL', async ({ page }) => {
  await synthesize(page, summaryVoice(page), true);
  await example(page).click();
  await page.evaluate(() => window.speechFixture.completePlay());
  await expect(example(page)).toHaveClass(/is-playing/u);
  await expect(summaryVoice(page)).toHaveAttribute('aria-label', '播放英文说法');
  expect(await page.evaluate(() => {
    const { players, revoked } = window.speechFixture;
    return revoked.filter(url => url === players[0].src).length;
  })).toBe(1);
});

test('recapturing identical text cancels synthesis without losing the chosen speed', async ({ page }) => {
  await selectVisibleText(page, 'deterministic');
  await page.getByLabel('朗读速度').selectOption('0.8');
  await selectionVoice(page).click();
  await expect(selectionVoice(page)).toBeDisabled();
  await selectVisibleText(page, 'deterministic');
  await expect(selectionVoice(page)).toBeEnabled({ timeout: 3000 });
  await expect(page.getByLabel('朗读速度')).toHaveValue('0.8');
  expect(await page.evaluate(() => {
    const first = window.speechFixture.generated[0];
    first.finish();
    return first.signal.aborted;
  })).toBe(true);
  await expect(selectionVoice(page)).toHaveAttribute('aria-label', '朗读选区');
  expect(await page.evaluate(() => window.speechFixture.players.length)).toBe(0);
});

test('natural completion releases the selection URL once, before the toolbar closes', async ({ page }) => {
  await selectVisibleText(page, 'deterministic');
  await synthesize(page, selectionVoice(page));
  await expect(selectionVoice(page)).toHaveAttribute('aria-label', '停止朗读');
  await page.evaluate(() => window.speechFixture.players[0].dispatchEvent(new Event('ended')));
  await expect(selectionVoice(page)).toHaveAttribute('aria-label', '重播选区');
  const releaseCount = () => page.evaluate(() => {
    const { players, revoked } = window.speechFixture;
    return revoked.filter(url => url === players[0].src).length;
  });
  expect(await releaseCount()).toBe(1);
  await page.keyboard.press('Escape');
  await expect(selectionVoice(page)).toHaveCount(0);
  expect(await releaseCount()).toBe(1);
});

test('opening a card loads its summary, not the selection toolbar', async ({ page }) => {
  const chunks = () => page.evaluate(() => performance.getEntriesByType('resource')
    .map(resource => resource.name.split('/').pop()));
  const before = await chunks();
  expect(before.some(name => name.startsWith('CardSummaryStrip-'))).toBe(true);
  expect(before.some(name => name.startsWith('CardSelectionToolbar-'))).toBe(false);
  await selectVisibleText(page, 'deterministic');
  await expect(selectionVoice(page)).toBeVisible();
  expect((await chunks()).some(name => name.startsWith('CardSelectionToolbar-'))).toBe(true);
});

test('Escape cancels a delayed keyboard toolbar and its controls are requested in parallel', async ({ page }) => {
  const gate = Promise.withResolvers();
  const toolbarScript = /\/assets\/CardSelectionToolbar-[^/]+\.js$/u;
  await page.route(toolbarScript, async route => {
    await gate.promise;
    return route.continue();
  });
  const toolbar = page.getByTestId('card-selection-toolbar');
  const word = page.getByTestId('react-card-content').locator('.pronunciation-token').first();
  await word.waitFor();
  const requested = [];
  page.on('request', request => requested.push(request.url().split('/').pop()));
  const ready = page.waitForResponse(toolbarScript, { timeout: 10000 }).catch(() => null);
  try {
    await word.press('Shift+F10');
    await expect.poll(() => requested.some(name => name.startsWith('CardSelectionToolbar-'))).toBe(true);
    await expect.poll(() => requested.some(name => name.startsWith('SelectionTtsControls-'))).toBe(true);
    await expect.poll(() => requested.some(name => name.startsWith('SelectionGlossaryInline-'))).toBe(true);
    await page.keyboard.press('Escape');
  } finally {
    gate.resolve();
  }
  expect((await ready)?.ok()).toBe(true);
  await expect(page.getByTestId('react-card-content')).toBeFocused();
  await expect(toolbar).toHaveCount(0);
  await word.press('Shift+F10');
  await expect(toolbar).toBeVisible();
  await expect.poll(() => toolbar.evaluate(el => el.contains(document.activeElement))).toBe(true);
});

test('the compact gloss skips the editor and capabilities until details are requested', async ({ page }) => {
  const gate = Promise.withResolvers();
  const requested = [];
  page.on('request', request => requested.push(request.url().split('/').pop()));
  await page.route(/\/assets\/SelectionGlossaryDetails-[^/]+\.js$/u, async route => {
    await gate.promise;
    return route.continue();
  });
  const trigger = page.getByRole('button', { name: '打开释义选项' });
  const details = page.getByRole('region', { name: '释义详情' });
  try {
    await selectVisibleText(page, 'deterministic');
    await expect(trigger).toBeVisible();
    expect(requested.some(name => name.startsWith('SelectionGlossaryDetails-'))).toBe(false);
    expect(requested).not.toContain('capabilities');
    await trigger.click();
    await expect(page.getByText('正在载入释义详情…')).toBeVisible();
    await trigger.press('Escape');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(trigger).toBeFocused();
  } finally {
    gate.resolve();
  }
  await expect(details).toHaveCount(0);
  await trigger.click();
  await expect(details).toBeVisible();
  await expect.poll(() => requested.filter(name => name === 'capabilities').length).toBe(1);
  expect(requested.filter(name => name.startsWith('SelectionGlossaryDetails-'))).toHaveLength(1);
});
