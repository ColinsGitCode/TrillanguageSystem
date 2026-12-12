const { test, expect } = require('@playwright/test');
const { resetServerState } = require('./fixtures/resetServerState');
const { enqueueAndWait } = require('./fixtures/cardSelection');

const title = 'reading editor fixture';

test.beforeEach(async ({ request, page }) => {
  await resetServerState(request);
  await enqueueAndWait(request, title, 'trilingual');
  page.on('pageerror', error => { throw error; });
});

async function openEditor(page) {
  await page.goto('/');
  await page.getByTestId('react-file-list').getByRole('button').filter({ hasText: title }).click();
  const token = page.getByTestId('react-card-content').locator('.pronunciation-token[data-pronunciation-surface="テスト"]').first();
  const dialog = page.getByRole('dialog', { name: '读音详情' });
  await token.press('Enter');
  await expect(dialog).toBeVisible();
  return {
    token, dialog,
    input: dialog.getByLabel('修正平假名'),
    save: dialog.locator('.pronunciation-correction').filter({ has: page.getByLabel('修正平假名') }).getByRole('button', { name: '保存' }),
  };
}

// Delay a real request against the isolated test DB, not the server response or its revision.
async function delayReadingSave(page) {
  const { promise, resolve } = Promise.withResolvers();
  await page.route('**/api/pronunciation/corrections', async route => {
    await promise;
    await route.continue();
  });
  return { release: resolve, response: page.waitForResponse(r => r.url().endsWith('/api/pronunciation/corrections')) };
}

test('a late reading correction updates the token without dismissing a reopened editor', async ({ page }) => {
  const { token, dialog, input, save } = await openEditor(page);
  const { release, response } = await delayReadingSave(page);
  await input.fill('てすとあ');
  try {
    await save.click();
    await expect(save).toBeDisabled();
    await input.press('Escape');
    await expect(dialog).toBeHidden();
    await token.press('Enter');
    await input.fill('てすとい');
  } finally {
    release();
  }
  expect((await response).status()).toBe(201);
  await expect(token).toHaveAttribute('data-pronunciation-reading', 'てすとあ');
  await expect(input).toHaveValue('てすとい');
  await expect(page.getByText('读音修正已保存', { exact: true })).toHaveCount(0);
  await save.click();
  await expect(token).toHaveAttribute('data-pronunciation-reading', 'てすとい');
  await expect(dialog).toBeHidden();
});

test('a late reading save updates its original card but not the next editor', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await enqueueAndWait(request, 'second reading fixture', 'trilingual');
  const { token, dialog, input, save } = await openEditor(page);
  const pager = page.getByTestId('card-modal-pagerbar');
  const move = pager.getByRole('button', { name: /^(上一张|下一张)/ });
  const position = pager.locator('.lesson-card-position');
  const original = await position.innerText();
  const expectEditorAbovePager = async () => {
    const editor = await dialog.boundingBox();
    const footer = await pager.boundingBox();
    expect(editor.y + editor.height).toBeLessThanOrEqual(footer.y);
  };
  const { release, response } = await delayReadingSave(page);
  const applied = page.waitForRequest(r => r.url().endsWith('/api/pronunciation/telemetry')
    && r.postDataJSON()?.action === 'correction' && r.postDataJSON().outcome === 'success');
  try {
    await expectEditorAbovePager();
    await input.fill('てすとあ');
    await save.click();
    await expect(save).toBeDisabled();
    await move.click();
    await expect(position).not.toHaveText(original);
    await expect(dialog).toBeHidden();
    await token.press('Enter');
    await expect(input).toBeVisible();
    await input.fill('てすとい');
  } finally {
    release();
  }
  expect((await response).status()).toBe(201);
  await applied;
  await expect(input).toHaveValue('てすとい');
  await expect(token).not.toHaveAttribute('data-pronunciation-reading', 'てすとあ');
  await expect(page.getByText('读音修正已保存', { exact: true })).toHaveCount(0);
  await expectEditorAbovePager();
  await move.click();
  await expect(position).toHaveText(original);
  await expect(token).toHaveAttribute('data-pronunciation-reading', 'てすとあ');
});

test('a pending origin correction cannot disable or report an error in a new editor', async ({ page }) => {
  const { promise, resolve } = Promise.withResolvers();
  await page.route('**/api/language-metadata/corrections', async route => {
    await promise;
    await route.fulfill({ status: 409, json: { code: 'LANGUAGE_METADATA_PROPOSAL_CONFLICT' } });
  });
  const { token, dialog } = await openEditor(page);
  const origin = dialog.getByTestId('origin-term-input');
  await origin.fill('first draft');
  const response = page.waitForResponse(r => r.url().endsWith('/api/language-metadata/corrections'));
  try {
    await dialog.getByTestId('origin-correct').click();
    await expect(origin).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await token.press('Enter');
    await expect(origin).toBeEnabled();
    await origin.fill('new draft');
  } finally {
    resolve();
  }
  expect((await response).status()).toBe(409);
  await expect(origin).toHaveValue('new draft');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await dialog.getByTestId('origin-correct').click();
  await expect(dialog.getByRole('alert')).toContainText('重新打开');
  await expect(origin).toHaveValue('new draft');
});

test('temporary readings remain read-only even when the library card is writable', async ({ page }) => {
  await page.route('**/api/pronunciation?*', async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.document.persisted = false;
    await route.fulfill({ response, json: data });
  });
  const { dialog, input, save } = await openEditor(page);
  await expect(input).toBeDisabled();
  await expect(save).toBeDisabled();
  await expect(dialog).toContainText('只读临时注音');
});

test('a queued focus scroll does not dismiss the editor, but moving the reader does', async ({ page }) => {
  const { dialog } = await openEditor(page);
  const reader = page.locator('.react-card-scroll');
  const scrolled = await reader.evaluate(node => node.scrollTop);
  // Keyboard focus can move the reader before Enter and deliver its scroll event afterwards.
  await reader.dispatchEvent('scroll');
  await expect(dialog).toBeVisible();
  await reader.evaluate((node, top) => { node.scrollTop = top > 0 ? 0 : 64; }, scrolled);
  await expect(dialog).toBeHidden();
});

test('passing over another reading cannot replace an open correction draft', async ({ page }) => {
  const { input, dialog } = await openEditor(page);
  await input.fill('てすとあ');
  const word = page.getByTestId('react-card-content').locator('.pronunciation-token:not([data-pronunciation-surface="テスト"])').first();
  await expect(word).toBeAttached();
  await page.clock.install();
  await word.dispatchEvent('mouseover', { relatedTarget: null });
  await page.clock.runFor(350);
  await expect(dialog).toBeVisible();
  await expect(input).toHaveValue('てすとあ');
  await expect(page.getByRole('tooltip', { name: '日语读音' })).toHaveCount(0);
});

test('leaving a word before the tooltip delay cancels its keyboard preview', async ({ page }) => {
  const { token, dialog } = await openEditor(page);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  const close = page.getByTestId('react-card-modal-close');
  await close.focus();
  await page.clock.install();
  await token.focus();
  await close.focus();
  await page.clock.runFor(350);
  await expect(close).toBeFocused();
  await expect(page.getByRole('tooltip', { name: '日语读音' })).toHaveCount(0);
});
