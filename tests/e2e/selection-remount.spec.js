const { test, expect } = require('@playwright/test');
const { resetServerState } = require('./fixtures/resetServerState');
const { enqueueAndWait, selectVisibleText } = require('./fixtures/cardSelection');

const title = 'delayed reader fixture';
const word = 'deterministic';

function highlight(page) {
  return page.evaluate(() => {
    const active = CSS.highlights.get('three-lans-active-selection');
    const range = active && Array.from(active)[0];
    return range?.startContainer.isConnected ? range.toString() : null;
  });
}

for (const timing of ['before', 'after']) {
  test(`a late reader render ${timing} the toolbar mounts restores its highlight and placement`, async ({ page, request }) => {
    await resetServerState(request);
    await enqueueAndWait(request, title, 'trilingual');
    const reader = Promise.withResolvers();
    const toolbar = Promise.withResolvers();
    await page.route('**/api/card-reader/canary?generationId=*', async route => {
      await reader.promise;
      return route.continue();
    });
    if (timing === 'before') {
      await page.route(/\/assets\/CardSelectionToolbar-[^/]+\.js$/u, async route => {
        await toolbar.promise;
        return route.continue();
      });
    }
    const select = page.getByTestId('card-selection-toolbar');
    const open = page.getByRole('button', { name: '生成卡片', exact: true });
    try {
      await page.goto('/');
      await page.getByTestId('react-file-list').getByRole('button').filter({ hasText: title }).click();
      await selectVisibleText(page, word);
      if (timing === 'after') {
        await expect(open).toBeVisible();
        await expect.poll(() => highlight(page)).toBe(word);
        await open.click();
        await expect(page.getByRole('menu')).toBeVisible();
      }
      reader.resolve();
      await expect(page.getByTestId('card-reader-v3-surface')).toBeVisible();
    } finally {
      reader.resolve();
      toolbar.resolve();
    }
    await expect(select).toBeVisible();
    await expect.poll(() => highlight(page), { timeout: 3000 }).toBe(word);
    await expect.poll(() => select.evaluate(node => {
      const range = Array.from(CSS.highlights.get('three-lans-active-selection'))[0];
      const rect = range.getBoundingClientRect();
      const box = node.getBoundingClientRect();
      return box.left < rect.right && box.right > rect.left &&
        Math.min(Math.abs(box.bottom - rect.top), Math.abs(box.top - rect.bottom)) < 40;
    })).toBe(true);
    if (timing === 'after') {
      await expect(page.getByRole('menu')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(open).toBeFocused();
    }
    await expect(page.getByTestId('card-selection-preview')).toHaveAttribute('title', word);
    await page.getByTestId('react-card-modal-close').click();
    await expect.poll(() => highlight(page)).toBeNull();
  });
}

test('a replacement with only an unrelated match does not inherit the highlight', async ({ page, request }) => {
  await resetServerState(request);
  await enqueueAndWait(request, title, 'trilingual');
  await page.goto('/');
  await page.getByTestId('react-file-list').getByRole('button').filter({ hasText: title }).click();
  await expect(page.getByTestId('card-reader-v3-surface')).toBeVisible();
  await selectVisibleText(page, word);
  await expect.poll(() => highlight(page)).toBe(word);
  await page.getByTestId('react-card-content').evaluate((root, text) => {
    root.textContent = 'Unrelated: ' + text + ' now appears elsewhere.';
  }, word);
  await expect.poll(() => highlight(page), { timeout: 3000 }).toBeNull();
});
