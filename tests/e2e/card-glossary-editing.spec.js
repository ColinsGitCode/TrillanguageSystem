const { test, expect } = require('@playwright/test');
const { resetServerState } = require('./fixtures/resetServerState');
const { enqueueAndWait, selectVisibleText } = require('./fixtures/cardSelection');

const title = 'glossary isolation fixture';
const trigger = page => page.getByRole('button', { name: '打开释义选项' });
const edit = page => page.getByRole('button', { name: '纠正释义' });
const input = page => page.getByRole('textbox', { name: '中文释义' });
const save = page => page.getByRole('button', { name: '保存中文释义' });
const propose = page => page.getByRole('button', { name: 'AI 释义候选' });

test.beforeEach(async ({ page, request }) => {
  await resetServerState(request);
  await enqueueAndWait(request, title, 'trilingual');
  page.on('pageerror', error => { throw error; });
  await page.route('**/api/local-glossary/capabilities', route => route.fulfill({
    json: { success: true, contextExplanation: true },
  }));
  await page.route('**/api/local-glossary/feedback', route => route.fulfill({ json: { success: true } }));
});

async function openGlossary(page, missing = false) {
  const first = { id: 71, version: 3, zhGloss: '确定的', sourceKind: 'manual', confidence: 'high' };
  const second = { id: 72, version: 5, zhGloss: '决定论的', sourceKind: 'imported', confidence: 'medium' };
  await page.route('**/api/local-glossary/lookup*', route => route.fulfill({
    json: { success: true, lookup: { gloss: missing ? null : first, alternatives: missing ? [] : [second] } },
  }));
  await page.goto('/');
  await page.getByTestId('react-file-list').getByRole('button').filter({ hasText: title }).click();
  await selectVisibleText(page, 'deterministic');
  await expect(page.locator('.csa-gloss')).toContainText(missing ? '暂无本地释义' : first.zhGloss);
  await trigger(page).click();
}

test('editing a gloss pins the entry and version even if another candidate is activated', async ({ page }) => {
  const writes = [];
  await page.route('**/api/local-glossary/entries/*', route => {
    const request = route.request();
    writes.push([request.method(), request.url().split('/').pop(), request.postDataJSON()]);
    return route.fulfill({ json: { success: true } });
  });
  await openGlossary(page);
  await edit(page).click();
  await input(page).fill('修订本义');
  const alternative = page.getByRole('radio', { name: '决定论的' });
  await alternative.evaluate(radio => radio.click());
  await save(page).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes).toEqual([['PATCH', '71', { expectedVersion: 3, canonicalForm: 'deterministic', zhGloss: '修订本义' }]]);
  await expect(input(page)).toHaveCount(0);
  await expect(alternative).toBeEnabled();
});

test('recapturing the exact same text resets the glossary draft but collapsing keeps it', async ({ page }) => {
  await openGlossary(page);
  await edit(page).click();
  await input(page).fill('unsaved gloss');
  await page.getByRole('button', { name: '收起释义详情' }).click();
  await trigger(page).click();
  await expect(input(page)).toHaveValue('unsaved gloss');
  await selectVisibleText(page, 'deterministic');
  await expect(trigger(page)).toHaveAttribute('aria-expanded', 'false');
  await trigger(page).click();
  await expect(input(page)).toHaveCount(0);
  await edit(page).click();
  await expect(input(page)).toHaveValue('确定的');
});

test('a delayed glossary write cannot announce success or close the next edit', async ({ page }) => {
  const gate = Promise.withResolvers();
  await page.route('**/api/local-glossary/entries/*', async route => {
    await gate.promise;
    await route.fulfill({ json: { success: true } });
  });
  await openGlossary(page);
  const response = page.waitForResponse(r => r.url().endsWith('/api/local-glossary/entries/71'));
  try {
    await edit(page).click();
    await input(page).fill('first revision');
    await save(page).click();
    await expect(save(page)).toBeDisabled();
    await selectVisibleText(page, 'Playwright');
    await expect(trigger(page)).toHaveAttribute('aria-expanded', 'false');
    await trigger(page).click();
    await edit(page).click();
    await input(page).fill('new draft');
  } finally {
    gate.resolve();
  }
  expect((await response).ok()).toBeTruthy();
  await expect(input(page)).toHaveValue('new draft');
  await page.getByRole('button', { name: '收起释义详情' }).click();
  await trigger(page).click();
  await expect(input(page)).toHaveValue('new draft');
  await expect(page.getByText('本地释义已更新', { exact: true })).toHaveCount(0);
});

test('AI proposal and manual edits cannot replace each other or leak a dismissed explanation', async ({ page }) => {
  await page.route('**/api/local-glossary/proposals', route => route.fulfill({
    json: { success: true, proposal: { id: 170, zhGloss: '备选', explanation: '仅在候选中展示' } },
  }));
  await openGlossary(page, true);
  await propose(page).click();
  await expect(input(page)).toHaveValue('备选');
  await expect(edit(page)).toBeDisabled();
  await input(page).press('Escape');
  await expect(edit(page)).toBeFocused();
  await edit(page).click();
  await expect(input(page)).toHaveValue('');
  await expect(propose(page)).toBeDisabled();
  await expect(page.getByText('仅在候选中展示')).toHaveCount(0);
});

test('a version conflict refreshes the entry without discarding or silently resubmitting the draft', async ({ page }) => {
  await openGlossary(page);
  const versions = [];
  await page.route('**/api/local-glossary/entries/71', route => {
    versions.push(route.request().postDataJSON().expectedVersion);
    if (versions.length === 1) return route.fulfill({
      status: 409, json: { code: 'LOCAL_GLOSSARY_VERSION_CONFLICT', error: 'conflict' },
    });
    return route.fulfill({ json: { success: true } });
  });
  await page.route('**/api/local-glossary/lookup*', route => route.fulfill({
    json: { success: true, lookup: {
      gloss: { id: 71, version: 4, zhGloss: '另一设备的释义', sourceKind: 'manual', confidence: 'high' },
    } },
  }));
  await edit(page).click();
  await input(page).fill('未保存的草稿');
  await save(page).click();
  await expect(page.getByText('释义已变化，请重新选择后再试', { exact: true })).toBeVisible();
  await expect(page.locator('.csa-gloss')).toContainText('另一设备的释义', { timeout: 3500 });
  await expect(input(page)).toHaveValue('未保存的草稿');
  expect(versions).toEqual([3]);
  await input(page).press('Escape');
  await edit(page).click();
  await expect(input(page)).toHaveValue('另一设备的释义');
  await input(page).fill('核对后的释义');
  await save(page).click();
  await expect(input(page)).toHaveCount(0);
  expect(versions).toEqual([3, 4]);
});
