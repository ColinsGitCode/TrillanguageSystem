const { test, expect } = require('@playwright/test');
const { resetServerState } = require('./fixtures/resetServerState');
const { enqueueAndWait, selectVisibleText } = require('./fixtures/cardSelection');

const title = 'dialog lifecycle fixture';
const listedCard = page => page.getByTestId('react-file-list').locator('button').filter({ hasText: title });
const more = page => page.getByTestId('card-more-menu-trigger');
const prompt = page => page.getByRole('alertdialog', { name: '确认删除卡片' });
const confirm = page => prompt(page).getByRole('button', { name: '确认删除', exact: true });

test.beforeEach(async ({ request, page }) => {
  await resetServerState(request);
  await enqueueAndWait(request, title, 'trilingual', { targetFolder: '20260714' });
  page.on('pageerror', error => { throw error; });
});

async function openCard(page, { native = false, addToToday = false } = {}) {
  if (native) await page.addInitScript(() => sessionStorage.setItem('three-lans:native-overlays', '1'));
  await page.goto('/');
  if (addToToday) {
    await page.getByTestId('factory-composer-trigger').click();
    await page.getByTestId('react-phrase-input').fill(title);
    await page.getByTestId('factory-duplicate-card-panel').getByRole('button', { name: '加入今日' }).click();
    await expect(page.getByTestId('react-file-list')).toContainText('今日再次学习');
  }
  await listedCard(page).click();
  await expect(page.getByTestId('react-card-content')).toContainText(title);
}

async function requestDelete(page) {
  await more(page).click();
  await page.getByRole('menuitem', { name: '删除这张卡…' }).click();
}

test('a failed delete can be retried and a new confirmation starts clean', async ({ page }) => {
  let attempts = 0;
  await page.route('**/api/records/**', route => {
    if (route.request().method() === 'DELETE' && ++attempts <= 2) {
      return route.fulfill({ status: 409, json: { error: 'conflict' } });
    }
    return route.continue();
  });
  await openCard(page);
  await requestDelete(page);
  await confirm(page).click();
  await expect(prompt(page)).toContainText('删除失败，请重试。');
  await prompt(page).getByRole('button', { name: '取消' }).click();
  await expect(more(page)).toBeFocused();
  await requestDelete(page);
  await expect(prompt(page)).toBeVisible();
  await expect(prompt(page)).not.toContainText('删除失败');
  await confirm(page).click();
  await expect(prompt(page)).toContainText('删除失败，请重试。');
  await confirm(page).click();
  await expect(page.getByTestId('react-card-modal')).toHaveCount(0);
  expect(attempts).toBe(3);
});

test('adding the first virtual card to today selects the new date until its last card is deleted', async ({ page }) => {
  await openCard(page, { addToToday: true });
  await requestDelete(page);
  await confirm(page).click();
  await expect(page.getByTestId('react-card-modal')).toHaveCount(0);
  await expect(listedCard(page)).toHaveCount(0);
  await expect(page.getByTestId('factory-duplicate-card-panel')).toHaveCount(0);
});

test('deleting an older card added to today removes it without a reload', async ({ page, request }) => {
  await enqueueAndWait(request, 'unrelated current card', 'trilingual');
  await openCard(page, { addToToday: true });
  await requestDelete(page);
  await confirm(page).click();
  await expect(page.getByTestId('react-card-modal')).toHaveCount(0);
  const today = await request.get('/api/card-engagement/today');
  expect((await today.json()).cards.map(card => card.phrase)).not.toContain(title);
  await expect(listedCard(page)).toHaveCount(0);
  await expect(page.getByTestId('react-file-list')).toContainText('unrelated current card');
  await expect(page.getByTestId('factory-duplicate-card-panel')).toHaveCount(0);
});

test('native cancel dismisses only the delete prompt and returns focus', async ({ page }) => {
  await openCard(page, { native: true });
  await requestDelete(page);
  await expect(prompt(page).getByRole('button', { name: '取消' })).toBeFocused();
  await page.locator('dialog.native-card-owner').dispatchEvent('cancel', { cancelable: true });
  await expect(prompt(page)).toHaveCount(0);
  await expect(more(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(listedCard(page)).toBeFocused();
});

test('native cancel and Escape cannot close a pending delete', async ({ page }) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let attempts = 0;
  await page.route('**/api/records/**', async route => {
    if (route.request().method() === 'DELETE') {
      attempts++;
      await gate;
    }
    await route.continue();
  });
  await openCard(page, { native: true });
  await requestDelete(page);
  try {
    // Repeated activation and a native cancel may precede the first busy paint.
    await confirm(page).evaluate(button => {
      button.click();
      button.click();
      button.closest('dialog').dispatchEvent(new Event('cancel', { cancelable: true }));
    });
    await expect(prompt(page)).toHaveAttribute('aria-busy', 'true');
    await page.keyboard.press('Escape');
    await page.locator('dialog.native-card-owner').dispatchEvent('cancel', { cancelable: true });
    await expect(prompt(page).getByRole('button', { name: '删除中…' })).toBeDisabled();
    await expect(prompt(page).getByRole('button', { name: '取消' })).toBeDisabled();
  } finally {
    release();
  }
  await expect(page.getByTestId('react-card-modal')).toHaveCount(0);
  await expect(listedCard(page)).toHaveCount(0);
  expect(attempts).toBe(1);
});

test('discarding a draft opens a separate delete confirmation, never a delete request', async ({ page }) => {
  const deletes = [];
  page.on('request', request => { if (request.method() === 'DELETE') deletes.push(request.url()); });
  await openCard(page, { native: true });
  await selectVisibleText(page, 'deterministic');
  await page.getByRole('button', { name: '更多学习操作' }).click();
  await page.getByRole('menuitem', { name: '记笔记', exact: true }).click();
  await page.getByRole('textbox', { name: '阅读笔记' }).fill('unfinished');
  await requestDelete(page);
  const draft = page.getByRole('alertdialog', { name: '笔记尚未保存' });
  await expect(draft).toBeVisible();
  await expect(prompt(page)).toHaveCount(0);
  await page.locator('dialog.native-card-owner').dispatchEvent('cancel', { cancelable: true });
  const input = page.getByRole('textbox', { name: '阅读笔记' });
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('unfinished');
  await requestDelete(page);
  await draft.getByRole('button', { name: /放弃修改/ }).click();
  await expect(prompt(page).getByRole('button', { name: '取消' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(more(page)).toBeFocused();
  expect(deletes).toEqual([]);
});
