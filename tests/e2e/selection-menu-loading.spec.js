const { test, expect } = require('@playwright/test');
const { resetServerState } = require('./fixtures/resetServerState');
const { enqueueAndWait, selectVisibleText } = require('./fixtures/cardSelection');

const title = 'selection menu fixture';
const surface = /\/assets\/SelectionMenuSurface-[^/]+\.js$/u;
const toolbar = page => page.getByTestId('card-selection-toolbar');
const button = (page, name) => toolbar(page).getByRole('button', { name, exact: true });
const menu = page => page.getByRole('menu');

test.beforeEach(async ({ page, request }) => {
  await resetServerState(request);
  await enqueueAndWait(request, title, 'trilingual');
  page.on('pageerror', error => { throw error; });
  await page.goto('/');
  await page.getByTestId('react-file-list').getByRole('button').filter({ hasText: title }).click();
  await expect(page.getByTestId('card-summary')).toBeVisible();
  await expect(page.getByTestId('react-card-content').locator('.pronunciation-token').first()).toBeVisible();
});

async function select(page) {
  await selectVisibleText(page, 'deterministic');
  await expect(button(page, '标记选区')).toBeEnabled();
  await expect(button(page, '更多学习操作')).toBeVisible();
  await expect(button(page, '生成卡片')).toBeVisible();
  await expect(button(page, '打开释义选项')).toBeVisible();
  await expect(button(page, '朗读选区')).toBeVisible();
}

test('selection and keyboard focus alone never load the menu; all three actions share it', async ({ page }) => {
  const requests = [];
  page.on('request', req => { if (surface.test(req.url())) requests.push(req.url()); });
  const scripts = () => page.evaluate(() => performance.getEntriesByType('resource')
    .filter(item => /\/assets\/.*\.js$/u.test(item.name)).map(item => item.name.split('/').pop()));
  const before = await scripts();
  await select(page);
  await button(page, '标记选区').focus();
  const selected = await scripts();
  expect(requests).toHaveLength(0);
  for (const [label, key] of [['生成卡片', 'Enter'], ['标记选区', 'ArrowDown'], ['更多学习操作', 'Space']]) {
    const trigger = button(page, label);
    await trigger.press(key);
    await expect(menu(page)).toBeVisible();
    await expect(menu(page).getByRole('menuitem').first()).toBeFocused({ timeout: 3000 });
    await page.keyboard.press('Escape');
    await expect(menu(page)).toHaveCount(0);
    await expect(trigger).toBeFocused();
  }
  const opened = await scripts();
  if (process.env.MENU_PROBE === '1') console.log('MENU_PROBE', JSON.stringify({ before, selected, opened }));
  expect(requests).toHaveLength(1);
});

async function holdMenu(page) {
  const gate = Promise.withResolvers();
  await page.route(surface, async route => {
    await gate.promise;
    return route.continue();
  });
  return gate.resolve;
}

test('Escape cancels a delayed first open without closing the toolbar', async ({ page }) => {
  const release = await holdMenu(page);
  const trigger = button(page, '生成卡片');
  try {
    await select(page);
    await trigger.press('Enter');
    await expect(trigger).toHaveAttribute('aria-busy', 'true', { timeout: 3000 });
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(trigger).not.toHaveAttribute('aria-busy', 'true');
  } finally {
    release();
  }
  await button(page, '标记选区').click();
  await expect(menu(page).getByRole('menuitem', { name: '红色重点' })).toBeVisible();
  await expect(menu(page)).toHaveCount(1);
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
});

test('reselecting the same word invalidates a delayed open, even without a blur', async ({ page }) => {
  const release = await holdMenu(page);
  const trigger = button(page, '更多学习操作');
  try {
    await select(page);
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-busy', 'true', { timeout: 3000 });
    await selectVisibleText(page, 'deterministic');
    await expect(trigger).not.toHaveAttribute('aria-busy', 'true');
  } finally {
    release();
  }
  await button(page, '生成卡片').click();
  await expect(menu(page).getByRole('menuitem', { name: '三语卡' })).toBeVisible();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(menu(page)).toHaveCount(1);
});

test('a failed menu download leaves the selection, glossary and copy action intact', async ({ page }) => {
  await page.route(surface, route => route.abort());
  await select(page);
  await button(page, '标记选区').click();
  await expect(page.getByRole('status').filter({ hasText: '菜单加载失败' })).toBeVisible({ timeout: 3000 });
  await expect(button(page, '复制选区')).toBeEnabled();
  await button(page, '打开释义选项').click();
  await expect(page.getByRole('region', { name: '释义详情' })).toBeVisible();
  await expect(page.getByTestId('card-selection-preview')).toHaveAttribute('title', 'deterministic');
});

test('switching triggers during a delayed download opens only the last menu', async ({ page }) => {
  const release = await holdMenu(page);
  const first = button(page, '生成卡片');
  const last = button(page, '标记选区');
  try {
    await select(page);
    await first.click();
    await expect(first).toHaveAttribute('aria-busy', 'true');
    await last.click();
    await expect(last).toHaveAttribute('aria-busy', 'true');
    await expect(first).not.toHaveAttribute('aria-busy', 'true');
  } finally {
    release();
  }
  await expect(menu(page).getByRole('menuitem', { name: '红色重点' })).toBeVisible();
  await expect(menu(page)).toHaveCount(1);
  await expect(first).toHaveAttribute('aria-expanded', 'false');
  await expect(last).toHaveAttribute('aria-expanded', 'true');
});
