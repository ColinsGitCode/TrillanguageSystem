const { test, expect } = require('@playwright/test');
const { resetServerState } = require('./fixtures/resetServerState');
const { enqueueAndWait, selectVisibleText, highlightedText } = require('./fixtures/cardSelection');

const title = 'selection input fixture';
const scopeScript = /\/assets\/selection-scope-[^/]+\.js$/u;
const toolbar = page => page.getByTestId('card-selection-toolbar');
const preview = page => page.getByTestId('card-selection-preview');
const button = (page, name) => toolbar(page).getByRole('button', { name, exact: true });

test.beforeEach(async ({ page, request }) => {
  await resetServerState(request);
  await enqueueAndWait(request, title, 'trilingual');
  await page.goto('/');
  await page.getByTestId('react-file-list').getByRole('button').filter({ hasText: title }).click();
  await expect(page.getByTestId('card-reader-v3-surface')).toBeVisible();
  await selectVisibleText(page, 'termin');
  await expect(preview(page)).toHaveAttribute('title', 'termin');
  await expect(button(page, '整句')).toBeVisible();
});

async function whileScopeLoads(page, act) {
  const gate = Promise.withResolvers();
  await page.route(scopeScript, async route => {
    await gate.promise;
    await route.continue();
  });
  const loaded = page.waitForEvent('requestfinished', r => scopeScript.test(r.url()));
  try {
    const started = page.waitForRequest(scopeScript, { timeout: 3500 });
    await button(page, '整句').click();
    await started;
    await act();
  } finally {
    gate.resolve();
  }
  await loaded;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

test('only the last scope click wins while the scope code is loading', async ({ page }) => {
  await whileScopeLoads(page, () => button(page, '词').click());
  await expect(button(page, '词')).toHaveAttribute('aria-pressed', 'true', { timeout: 3000 });
  await expect(preview(page)).toHaveAttribute('title', 'deterministic');
  await button(page, '原选').click();
  await expect(preview(page)).toHaveAttribute('title', 'termin');
});

test('Escape cancels an in-flight scope change without reopening the toolbar', async ({ page }) => {
  await whileScopeLoads(page, async () => {
    await page.keyboard.press('Escape');
    await expect(toolbar(page)).toBeHidden();
  });
  await expect(toolbar(page)).toHaveCount(0, { timeout: 2000 });
  await expect(page.getByTestId('react-card-modal')).toBeVisible();
});

test('a different selection supersedes an in-flight scope change', async ({ page }) => {
  await whileScopeLoads(page, () => selectVisibleText(page, 'Playwright'));
  await expect(preview(page)).toHaveAttribute('title', 'Playwright');
  await expect(button(page, '原选')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => window.getSelection().toString())).toBe('Playwright');
});

test('without Intl.Segmenter the phrase and original range still work', async ({ page }) => {
  await page.evaluate(() => Object.defineProperty(Intl, 'Segmenter', { value: undefined }));
  await button(page, '词').click();
  await expect(page.getByRole('status').filter({ hasText: '无法确定此范围' })).toBeVisible({ timeout: 3000 });
  await expect(preview(page)).toHaveAttribute('title', 'termin');
  await expect(button(page, '复制选区')).toBeEnabled();
  await button(page, '短语').click();
  await expect(button(page, '短语')).toHaveAttribute('aria-pressed', 'true');
  const phrase = 'We use "selection input fixture" as a deterministic Playwright smoke sample.';
  await expect(preview(page)).toHaveAttribute('title', phrase);
  expect(await page.evaluate(() => window.getSelection().toString().trim())).toBe(phrase);
  await button(page, '原选').click();
  await expect(preview(page)).toHaveAttribute('title', 'termin');
});

test('a failed scope download keeps the original tools and reports the failure', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route(scopeScript, route => route.abort());
  await button(page, '整句').click();
  await expect(page.getByRole('status').filter({ hasText: '选区范围加载失败' })).toBeVisible({ timeout: 3000 });
  await expect(preview(page)).toHaveAttribute('title', 'termin');
  await expect(button(page, '复制选区')).toBeEnabled();
  expect(errors).toEqual([]);
});

test('an ambiguous nested list keeps the original selection when expansion crosses a block', async ({ page }) => {
  await page.getByTestId('react-card-content').evaluate(root => {
    const list = document.createElement('ul');
    list.innerHTML = '<li>prefix <span>target</span><ul><li>other paragraph</li></ul></li>';
    root.prepend(list);
    const range = document.createRange();
    range.selectNodeContents(list.querySelector('span').firstChild);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    root.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await expect(preview(page)).toHaveAttribute('title', 'target');
  await button(page, '短语').click();
  await expect(page.getByRole('status').filter({ hasText: '无法确定此范围' })).toBeVisible({ timeout: 3000 });
  await expect(preview(page)).toHaveAttribute('title', 'target');
  await expect(button(page, '原选')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => window.getSelection().toString())).toBe('target');
});

test('scope changes cannot jump to a lone match in a replacement passage', async ({ page }) => {
  await page.getByTestId('react-card-content').evaluate(el => {
    el.innerHTML = '<p>An unrelated termin now appears elsewhere.</p>';
  });
  await expect.poll(() => highlightedText(page)).toBeNull();
  await button(page, '整句').click();
  await expect(page.getByRole('status').filter({ hasText: '无法确定此范围' })).toBeVisible({ timeout: 3000 });
  await expect(preview(page)).toHaveAttribute('title', 'termin');
  await expect(button(page, '原选')).toHaveAttribute('aria-pressed', 'true');
});

test('right click inside a recovered partial selection keeps its exact boundaries', async ({ page }) => {
  const content = page.getByTestId('react-card-content');
  await content.evaluate(el => { el.innerHTML = el.innerHTML; });
  await expect.poll(() => highlightedText(page)).toBe('termin');
  await content.evaluate(root => {
    const range = Array.from(CSS.highlights.get('three-lans-active-selection'))[0];
    const rect = range.getBoundingClientRect();
    root.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2,
    }));
  });
  await expect(button(page, '标记选区')).toBeFocused({ timeout: 3000 });
  await expect(preview(page)).toHaveAttribute('title', 'termin', { timeout: 2000 });
  expect(await page.evaluate(() => window.getSelection().toString())).toBe('termin');
});

test('Shift selection in a note is not a card selection gesture', async ({ page }) => {
  await button(page, '更多学习操作').click();
  await page.getByRole('menuitem', { name: '记笔记' }).click();
  const input = page.getByRole('textbox', { name: '阅读笔记' });
  await input.fill('draft');
  await input.press('Shift+ArrowLeft');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(input).toBeFocused({ timeout: 2000 });
  expect(await input.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd))).toBe('t');
  await expect(preview(page)).toHaveAttribute('title', 'termin', { timeout: 2000 });
});
