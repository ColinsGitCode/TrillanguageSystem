const { test, expect } = require('@playwright/test');
const { enqueueAndWait, selectVisibleText } = require('./fixtures/cardSelection');
const { resetServerState } = require('./fixtures/resetServerState');
const { swipeCard } = require('./fixtures/cardSwipe');

const pager = page => page.getByTestId('card-modal-pagerbar');
const position = page => pager(page).locator('.lesson-card-position');
const previous = page => pager(page).getByRole('button', { name: /^上一张/ });
const next = page => pager(page).getByRole('button', { name: /^下一张/ });

test.beforeEach(async ({ page, request }) => {
  await resetServerState(request);
  for (const title of ['first navigation fixture', 'second navigation fixture']) {
    await enqueueAndWait(request, title, 'trilingual');
  }
  await page.goto('/');
  await page.getByTestId('react-file-list').getByRole('button').first().click();
  await expect(position(page)).toHaveText('第 1 / 2 张');
  await expect(page.getByTestId('react-card-content')).toContainText('navigation fixture');
});

test('keyboard paging keeps focus in the card when the active edge button disappears', async ({ page }) => {
  await next(page).press('Enter');
  await expect(position(page)).toHaveText('第 2 / 2 张');
  await expect(previous(page)).toBeFocused();
  await previous(page).press('Enter');
  await expect(position(page)).toHaveText('第 1 / 2 张');
  await expect(next(page)).toBeFocused();
  const close = page.getByTestId('react-card-modal-close');
  await close.press('ArrowRight');
  await expect(position(page)).toHaveText('第 2 / 2 张');
  await expect(close).toBeFocused();
});

test('reader shortcuts leave IME composition alone and resume on a normal key', async ({ page }) => {
  const close = page.getByTestId('react-card-modal-close');
  const handled = await close.evaluate(button => ['ArrowRight', 'h'].map(key => {
    const event = new KeyboardEvent('keydown', { key, isComposing: true, bubbles: true, cancelable: true });
    button.dispatchEvent(event);
    return event.defaultPrevented;
  }));
  expect(handled).toEqual([false, false]);
  await expect(position(page)).toHaveText('第 1 / 2 张');
  await expect(page.getByTestId('card-recall-toggle')).toHaveAttribute('aria-pressed', 'false');
  await close.press('ArrowRight');
  await expect(position(page)).toHaveText('第 2 / 2 张');
});

test('a dirty note guards the same card across button, arrow and swipe', async ({ page }) => {
  await selectVisibleText(page, 'deterministic');
  await page.getByRole('button', { name: '更多学习操作' }).click();
  await page.getByRole('menuitem', { name: '记笔记', exact: true }).click();
  const input = page.getByRole('textbox', { name: '阅读笔记' });
  await input.fill('keep my note');
  for (const [width, height] of [[1280, 720], [1440, 960]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.locator('.card-note-panel').evaluate(panel => {
      const note = panel.getBoundingClientRect();
      const bar = document.querySelector('.lesson-card-pagerbar').getBoundingClientRect();
      return note.bottom <= bar.top && note.top >= 0;
    })).toBe(true);
  }
  await next(page).click();
  await expect(input).toBeFocused();
  await expect(page.locator('.card-selection-toast')).toContainText('请先保存或取消');
  await page.getByTestId('react-card-modal-close').press('ArrowRight');
  await swipeCard(page.locator('.react-card-scroll'), -110);
  await expect(position(page)).toHaveText('第 1 / 2 张');
  await expect(input).toHaveValue('keep my note');
  await page.locator('.csa-note-editor').getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '放弃修改' }).click();
  await next(page).click();
  await expect(position(page)).toHaveText('第 2 / 2 张');
});

test('a standalone card keeps reading shortcuts without a pager', async ({ page }) => {
  await page.getByTestId('react-card-modal-close').click();
  await page.getByTestId('factory-composer-trigger').click();
  await page.getByTestId('react-phrase-input').fill('first navigation fixture');
  await page.getByTestId('factory-duplicate-card-panel').getByRole('button', { name: '打开这张卡' }).click();
  const close = page.getByTestId('react-card-modal-close');
  await expect(page.getByTestId('react-card-content')).toContainText('first navigation fixture');
  await expect(pager(page)).toHaveCount(0);
  await close.press('ArrowRight');
  await expect(page.getByTestId('react-card-content')).toContainText('first navigation fixture');
  await close.press('h');
  await expect(page.getByTestId('card-recall-toggle')).toHaveAttribute('aria-pressed', 'true');
});
