const { test, expect } = require('@playwright/test');
const { swipeCard } = require('./fixtures/cardSwipe');
const { resetServerState } = require('./fixtures/resetServerState');
const { enqueueAndWait, selectVisibleText, highlightedText } = require('./fixtures/cardSelection');

const title = 'selection UX fixture';
const toolbar = (page) => page.getByTestId('card-selection-toolbar');
const details = (page) => page.getByRole('region', { name: '释义详情' });
const preview = (page) => page.getByTestId('card-selection-preview');
const correction = (page) => page.getByRole('button', { name: '纠正释义', exact: true });

async function openSelection(page, text = 'deterministic') {
  await page.goto('/');
  await page.getByTestId('react-file-list').locator('button').filter({ hasText: title }).click();
  await selectVisibleText(page, text);
  await expect(toolbar(page)).toBeVisible();
}
async function expand(page) {
  await page.getByRole('button', { name: '打开释义选项' }).click();
  await expect(details(page)).toBeVisible();
}
async function capabilities(page, enabled) {
  await page.route('**/api/local-glossary/capabilities', (route) => route.fulfill({ json: { success: true, contextExplanation: enabled } }));
}
async function mockGloss(page, { long = false, missing = false } = {}) {
  await page.route('**/api/local-glossary/lookup*', (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({ json: { success: true, lookup: {
      status: missing ? 'missing' : 'candidate', query: { text: url.searchParams.get('text'), language: url.searchParams.get('language') },
      gloss: missing ? null : { id: null, zhGloss: long ? '需要结合上下文进一步确认的较长中文解释'.repeat(6) : '使用者', sourceKind: 'dictionary', sourceDetail: 'JMdict · 英中桥接', confidence: 'low', partOfSpeech: 'n', senseKey: 'primary' },
      alternatives: missing ? [] : [{ id: null, zhGloss: '用户', sourceKind: 'dictionary', sourceDetail: '精选本地词典', confidence: 'medium', senseKey: 'alternative' }],
    } } });
  });
}
async function note(page) {
  await page.getByRole('button', { name: '更多学习操作' }).click();
  await page.getByRole('menuitem', { name: '记笔记', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '阅读笔记' })).toBeFocused();
}

// Independent fixtures prevent a failed UX case from skipping the remaining matrix.
test.beforeEach(async ({ request, page }) => {
  if (process.env.MWG_NATIVE_OVERLAYS === '1') await page.addInitScript(() => sessionStorage.setItem('three-lans:native-overlays', '1'));
  await resetServerState(request);
  await enqueueAndWait(request, title, 'trilingual');
  page.on('pageerror', (error) => { throw error; });
});

test('UX01 compact summary, low confidence, candidate choice and disclosure', async ({ page }) => {
  await mockGloss(page);
  await capabilities(page, true);
  let calls = 0;
  await page.route('**/api/local-glossary/explain', (route) => { calls++; return route.abort(); });
  await openSelection(page);
  await expect(toolbar(page)).toContainText('待确认');
  await expect(details(page)).toHaveCount(0);
  await expect(toolbar(page)).not.toContainText('JMdict');
  await toolbar(page).screenshot({ path: 'output/playwright/ux01-compact.png' });
  await expand(page);
  await expect(details(page)).toContainText('经英文桥接');
  await expect(details(page)).toContainText('JMdict');
  await page.getByRole('radio', { name: '用户', exact: true }).check();
  await expect(page.locator('.csa-gloss')).toContainText('用户');
  await expect(page.locator('.csa-gloss')).toContainText('需核对');
  await page.getByRole('button', { name: '收起释义详情' }).click();
  await expect(page.getByRole('button', { name: '打开释义选项' })).toBeFocused();
  await expand(page);
  await expect(page.getByRole('radio', { name: '用户', exact: true })).toBeChecked();
  expect(calls).toBe(0);
});

test('UX02 create and update a reusable glossary correction, cancel and blank validation', async ({ page }) => {
  await openSelection(page);
  await expand(page);
  await correction(page).click();
  const input = page.getByRole('textbox', { name: '中文释义' });
  await input.fill('   ');
  await expect(page.getByRole('button', { name: '保存中文释义' })).toBeDisabled();
  await input.fill('不应保存');
  await details(page).getByRole('button', { name: '取消', exact: true }).click();
  await expect(input).toHaveCount(0);
  await correction(page).click();
  await input.fill('可确定的');
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/local-glossary/entries') && r.request().method() === 'POST');
  await page.getByRole('button', { name: '保存中文释义' }).click();
  expect((await saved).status()).toBe(201);
  await expect(page.locator('.csa-gloss')).toContainText('可确定的');
  await page.reload();
  await page.getByTestId('react-file-list').locator('button').filter({ hasText: title }).click();
  await selectVisibleText(page, 'deterministic');
  await expect(page.locator('.csa-gloss')).toContainText('可确定的');
  await expand(page);
  await correction(page).click();
  await input.fill('确定性的');
  const updated = page.waitForResponse((r) => r.url().includes('/api/local-glossary/entries/') && r.request().method() === 'PATCH');
  await page.getByRole('button', { name: '保存中文释义' }).click();
  expect((await updated).status()).toBe(200);
  await expect(page.locator('.csa-gloss')).toContainText('确定性的');
});

test('UX03 glossary save failure preserves draft and supports retry', async ({ page }) => {
  let attempts = 0;
  await page.route('**/api/local-glossary/entries', (route) => {
    if (route.request().method() === 'POST' && ++attempts === 1) return route.fulfill({ status: 503, json: { error: 'fixture unavailable' } });
    return route.continue();
  });
  await openSelection(page); await expand(page); await correction(page).click();
  await page.getByRole('textbox', { name: '中文释义' }).fill('确定的');
  await page.getByRole('button', { name: '保存中文释义' }).click();
  await expect(page.locator('.card-selection-toast')).toContainText('保存失败');
  await expect(page.getByRole('textbox', { name: '中文释义' })).toHaveValue('确定的');
  await page.getByRole('button', { name: '保存中文释义' }).click();
  await expect(page.locator('.csa-gloss')).toContainText('确定的');
  expect(attempts).toBe(2);
});

test('UX04 AI disabled and lookup unavailable states retain other actions', async ({ page }) => {
  await capabilities(page, false);
  await page.route('**/api/local-glossary/lookup*', (route) => route.fulfill({ status: 503, json: { error: 'offline' } }));
  await openSelection(page); await expand(page);
  await expect(page.locator('.csa-gloss')).toContainText('暂不可用');
  await expect(page.getByRole('button', { name: '解释此处用法' })).toBeDisabled();
  await expect(details(page)).toContainText('AI 解释暂未启用');
  await expect(page.getByRole('button', { name: '复制选区' })).toBeEnabled();
  await expect(correction(page)).toBeEnabled();
});

test('UX05 AI loading prevents duplicate calls, error retry succeeds and collapse preserves result', async ({ page }) => {
  await capabilities(page, true);
  let calls = 0;
  let release;
  const barrier = new Promise((resolve) => { release = resolve; });
  await page.route('**/api/local-glossary/explain', async (route) => {
    calls++;
    if (calls === 1) { await barrier; return route.fulfill({ status: 502, json: { error: 'fixture failure' } }); }
    return route.fulfill({ json: { success: true, explanation: '此处强调结果是确定的。', model: 'fixture' } });
  });
  await openSelection(page); await expand(page);
  expect(calls).toBe(0);
  await page.getByRole('button', { name: '解释此处用法' }).click();
  await expect(page.getByRole('button', { name: '正在解释…' })).toBeDisabled();
  await expect.poll(() => calls).toBe(1);
  release();
  await expect(details(page).getByRole('alert')).toContainText('请重试');
  await page.getByRole('button', { name: '解释此处用法' }).click();
  await expect(page.locator('.csa-context-answer')).toContainText('此处强调');
  await expect(details(page).getByRole('alert')).toHaveCount(0);
  await page.getByRole('button', { name: '收起释义详情' }).click(); await expand(page);
  await expect(page.locator('.csa-context-answer')).toContainText('此处强调');
  expect(calls).toBe(2);
});

test('UX06 AI glossary proposal requires explicit acceptance and supports rejection', async ({ page }) => {
  await capabilities(page, true); await mockGloss(page, { missing: true });
  const decisions = [];
  await page.route('**/api/local-glossary/proposals', (route) => route.fulfill({ status: 201, json: { success: true, proposal: { id: 9901, zhGloss: '候选释义', explanation: '候选解释', status: 'pending' } } }));
  await page.route('**/api/local-glossary/proposals/9901/*', (route) => {
    decisions.push(route.request().url().split('/').pop());
    return route.fulfill({ json: { success: true } });
  });
  await openSelection(page); await expand(page);
  await page.getByRole('button', { name: 'AI 释义候选' }).click();
  await expect(page.getByRole('textbox', { name: '中文释义' })).toHaveValue('候选释义');
  expect(decisions).toEqual([]);
  await details(page).getByRole('button', { name: '取消', exact: true }).click();
  await expect.poll(() => decisions).toEqual(['reject']);
  await page.getByRole('button', { name: 'AI 释义候选' }).click();
  await page.getByRole('textbox', { name: '中文释义' }).fill('人工修订释义');
  await page.getByRole('button', { name: '保存中文释义' }).click();
  await expect.poll(() => decisions).toEqual(['reject', 'accept']);
});

test('UX07 notes cancel, blank validation, save, reload, edit and delete', async ({ page }) => {
  await openSelection(page); await note(page);
  await expect(page.getByRole('button', { name: '保存笔记' })).toBeDisabled();
  await page.getByRole('textbox', { name: '阅读笔记' }).fill('临时内容');
  await page.locator('.csa-note-editor').getByRole('button', { name: '取消' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '阅读笔记' })).toHaveCount(0);
  await note(page);
  await expect(page.getByRole('textbox', { name: '阅读笔记' })).toHaveValue('');
  await page.getByRole('textbox', { name: '阅读笔记' }).fill('确定性测试笔记');
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/annotations') && r.request().method() === 'POST');
  await page.getByRole('button', { name: '保存笔记' }).click();
  const { annotation } = await (await saved).json();
  await expect(toolbar(page)).toHaveCount(0);
  await expect(page.getByTestId('react-card-content')).toBeFocused();
  await page.reload();
  await page.getByTestId('react-file-list').locator('button').filter({ hasText: title }).click();
  const mark = page.getByTestId('react-card-content').locator('[data-annotation-id="' + annotation.id + '"]').first();
  await mark.click();
  await expect(page.getByRole('textbox', { name: '阅读笔记' })).toHaveValue('确定性测试笔记');
  await page.getByRole('textbox', { name: '阅读笔记' }).fill('更新后的笔记');
  const updated = page.waitForResponse((r) => r.url().includes('/api/annotations/') && r.request().method() === 'PATCH');
  await page.getByRole('button', { name: '保存笔记' }).click();
  expect((await updated).status()).toBe(200);
  await mark.click();
  await expect(page.getByRole('textbox', { name: '阅读笔记' })).toHaveValue('更新后的笔记');
  await page.getByRole('button', { name: '取消标记' }).click();
  await expect(mark).toHaveCount(0);
});

test('UX08 note failure preserves text and enables retry', async ({ page }) => {
  let attempts = 0;
  await page.route('**/api/annotations', (route) => {
    if (route.request().method() === 'POST' && ++attempts === 1) return route.fulfill({ status: 409, json: { error: 'conflict' } });
    return route.continue();
  });
  await openSelection(page); await note(page);
  await page.getByRole('textbox', { name: '阅读笔记' }).fill('应保留的草稿');
  await page.getByRole('button', { name: '保存笔记' }).click();
  await expect(page.locator('.csa-note-error')).toContainText('保存失败');
  await expect(page.getByRole('textbox', { name: '阅读笔记' })).toHaveValue('应保留的草稿');
  await expect(page.getByRole('button', { name: '保存笔记' })).toBeEnabled();
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/annotations') && r.request().method() === 'POST');
  await page.getByRole('button', { name: '保存笔记' }).click();
  expect((await saved).status()).toBe(201);
  expect(attempts).toBe(2);
});

test('UX12 Japanese ruby scopes preserve clean text in clipboard and every card generation payload', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const payloads = [];
  await page.route('**/api/generation-jobs', (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    payloads.push(route.request().postDataJSON());
    return route.fulfill({ status: 202, json: { job: { id: 99001, status: 'queued' } } });
  });
  await openSelection(page, '安定');
  for (const scope of ['词', '短语', '整句', '原选']) {
    await page.getByRole('button', { name: scope, exact: true }).click();
    await expect(preview(page)).toContainText('安定');
    expect(await preview(page).getAttribute('title')).not.toMatch(/あんてい|▶/);
  }
  await expect(preview(page)).toHaveAttribute('title', '安定');
  for (const [label, cardType] of [['三语卡', 'trilingual'], ['语法卡', 'grammar_ja'], ['场景卡', 'scenario_phrase']]) {
    if (payloads.length) await selectVisibleText(page, '安定');
    await page.getByRole('button', { name: '整句', exact: true }).click();
    await expect(preview(page)).not.toHaveAttribute('title', '安定');
    const text = await preview(page).getAttribute('title');
    expect(text.length).toBeGreaterThan(2);
    await page.getByRole('button', { name: '复制选区' }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
    await page.getByRole('button', { name: '生成卡片', exact: true }).click();
    await page.getByRole('menuitem', { name: label, exact: true }).click();
    await expect(toolbar(page)).toHaveCount(0);
    expect(payloads.at(-1)).toMatchObject({ phrase: text, card_type: cardType, source_mode: 'selection' });
  }
  expect(payloads).toHaveLength(3);
});

test('UX14 original selection survives replacement of the rendered card DOM', async ({ page }) => {
  await openSelection(page, '安定');
  await page.getByTestId('react-card-content').evaluate((el) => { el.innerHTML = el.innerHTML; });
  await page.getByRole('button', { name: '整句', exact: true }).click();
  await expect(preview(page)).not.toHaveAttribute('title', '安定');
  await expect(preview(page)).toContainText('安定');
  await page.getByRole('button', { name: '原选', exact: true }).click();
  await expect(preview(page)).toHaveAttribute('title', '安定');
});

test('UX13 all playback speeds, stop and replay use the captured selection', async ({ page }) => {
  await page.addInitScript(() => {
    class FakeAudio extends EventTarget {
      constructor(src) { super(); this.src = src; this.paused = true; }
      play() { this.paused = false; return Promise.resolve(); }
      pause() { this.paused = true; }
      removeAttribute() {}
      load() {}
    }
    window.Audio = FakeAudio;
    URL.createObjectURL = () => 'blob:fixture-audio';
    URL.revokeObjectURL = () => {};
  });
  const requests = [];
  await page.route('**/api/tts/selection', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { success: true, enabled: true, languages: ['en', 'ja'], speeds: [0.8, 1, 1.2], maxChars: 300 } });
    requests.push(route.request().postDataJSON());
    return route.fulfill({ body: Buffer.from('fixture-audio'), contentType: 'audio/mpeg' });
  });
  await openSelection(page);
  for (const speed of [0.8, 1, 1.2]) {
    await page.getByLabel('朗读速度').selectOption(String(speed));
    await page.getByRole('button', { name: '朗读选区', exact: true }).click();
    await expect(page.getByRole('button', { name: '停止朗读' })).toBeVisible();
    await expect(page.getByLabel('朗读速度')).toBeDisabled();
    expect(requests.at(-1)).toMatchObject({ text: 'deterministic', language: 'en', speed });
    await page.getByRole('button', { name: '停止朗读' }).click();
    await expect(page.getByRole('button', { name: '重播选区' })).toBeVisible();
  }
  await page.getByRole('button', { name: '重播选区' }).click();
  await expect(page.getByRole('button', { name: '停止朗读' })).toBeVisible();
  expect(requests).toHaveLength(4);
});

test('UX09 Escape restores focus through correction, details and toolbar layers', async ({ page }) => {
  await openSelection(page); await expand(page); await correction(page).click();
  await page.keyboard.press('Escape');
  await expect(correction(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(details(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: '打开释义选项' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(toolbar(page)).toHaveCount(0);
  await expect(page.getByTestId('react-card-modal')).toBeVisible();
});

test('UX10 note cancel restores focus and arrow keys keep textarea caret editing', async ({ page, request }) => {
  await enqueueAndWait(request, 'second paging fixture', 'trilingual');
  await openSelection(page); await note(page);
  const input = page.getByRole('textbox', { name: '阅读笔记' });
  await input.fill('笔记内容');
  await input.press('Home'); await input.press('ArrowRight');
  await expect(input).toBeFocused();
  expect(await input.evaluate((el) => el.selectionStart)).toBe(1);
  const pager = page.getByTestId('card-modal-pagerbar');
  const position = pager.locator('.lesson-card-position');
  const before = await position.innerText();
  await swipeCard(page.locator('.react-card-scroll'), before.includes('1 / 2') ? -110 : 110);
  await expect(position).toHaveText(before);
  await pager.getByRole('button', { name: /^(上一张|下一张)/ }).click();
  await expect(position).toHaveText(before);
  await expect(input).toHaveValue('笔记内容');
  await expect(input).toBeFocused();
  await input.press('Escape');
  await expect(page.getByRole('alertdialog', { name: '笔记尚未保存' })).toBeVisible();
  await page.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect(page.getByRole('button', { name: '更多学习操作' })).toBeFocused();
});

for (const theme of ['light', 'dark']) {
  for (const viewport of [{ width: 1024, height: 768 }, { width: 1440, height: 900 }]) {
    test('UX11 layout ' + theme + ' ' + viewport.width + ': long gloss, details and note remain within viewport', async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await mockGloss(page, { long: true });
      await openSelection(page); await expand(page);
      await details(page).getByRole('button', { name: '记笔记' }).click();
      await page.getByRole('textbox', { name: '阅读笔记' }).fill('较长笔记测试。'.repeat(50));
      const box = await toolbar(page).boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(7); expect(box.y).toBeGreaterThanOrEqual(7);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width - 7);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height - 7);
      expect(await toolbar(page).evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
      const noteBox = await page.locator('.card-note-panel').boundingBox();
      expect(noteBox.x).toBeGreaterThanOrEqual(0); expect(noteBox.y).toBeGreaterThanOrEqual(0);
      expect(noteBox.x + noteBox.width).toBeLessThanOrEqual(viewport.width);
      expect(noteBox.y + noteBox.height).toBeLessThanOrEqual(viewport.height);
      await page.screenshot({ path: 'output/playwright/ux11-' + theme + '-' + viewport.width + '.png' });
      await expect(page.getByRole('button', { name: '保存笔记' })).toBeVisible();
    });
  }
}

test('UX15 note draft survives scrolling, tabs and a new selection without retargeting its saved anchor', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openSelection(page); await note(page);
  const input = page.getByRole('textbox', { name: '阅读笔记' });
  await input.fill('滚动和切换后仍保留');
  const scroll = await page.locator('.react-card-scroll').boundingBox();
  await page.mouse.move(scroll.x + 60, scroll.y + scroll.height - 40);
  await page.mouse.wheel(0, 350);
  await expect(toolbar(page)).toHaveCount(0);
  await expect(input).toHaveValue('滚动和切换后仍保留');
  await page.getByRole('tab', { name: '生成信息' }).click();
  await expect(input).toHaveValue('滚动和切换后仍保留');
  await page.getByRole('tab', { name: '学习内容' }).click();
  await selectVisibleText(page, 'E2E');
  await note(page);
  await expect(input).toHaveValue('滚动和切换后仍保留');
  await expect(page.locator('.csa-note-editor blockquote')).toHaveText('deterministic');
  await page.screenshot({ path: 'output/playwright/ux15-retained-draft.png' });
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/annotations') && r.request().method() === 'POST');
  await page.getByRole('button', { name: '保存笔记' }).click();
  const response = await saved;
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON().selector.textQuote.exact).toBe('deterministic');
  await expect(input).toHaveCount(0);
  await expect(page.getByTestId('react-card-content').locator('[data-annotation-kind="note"]').first()).toContainText('deterministic');
});

test('UX16 dirty note guards close, backdrop, Escape and delete; explicit discard is required', async ({ page }) => {
  let writes = 0;
  page.on('request', (r) => { if (r.url().includes('/api/annotations') && r.method() !== 'GET') writes++; });
  await openSelection(page); await note(page);
  const input = page.getByRole('textbox', { name: '阅读笔记' });
  await input.fill('不能静默丢失');
  const dialog = page.getByRole('alertdialog', { name: '笔记尚未保存' });
  for (const action of ['close', 'backdrop', 'escape', 'delete']) {
    if (action === 'close') await page.getByTestId('react-card-modal-close').click();
    if (action === 'backdrop') await page.getByTestId('react-card-modal').click({ position: { x: 2, y: 2 } });
    if (action === 'escape') await page.getByTestId('react-card-modal-close').press('Escape');
    if (action === 'delete') {
      await page.getByRole('button', { name: '更多操作' }).click();
      await page.getByRole('menuitem', { name: '删除这张卡…' }).click();
    }
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: '继续编辑' })).toBeFocused();
    if (action === 'close') await page.screenshot({ path: 'output/playwright/ux16-discard-guard.png' });
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: /放弃修改/ })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('不能静默丢失');
    await expect(page.getByRole('alertdialog', { name: '确认删除卡片' })).toHaveCount(0);
  }
  await page.getByTestId('react-card-modal-close').click();
  await dialog.getByRole('button', { name: '放弃修改并关闭' }).click();
  await expect(page.getByTestId('react-card-modal')).toHaveCount(0);
  expect(writes).toBe(0);
});

test('UX17 note save in flight prevents card close and duplicate submissions', async ({ page }) => {
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route('**/api/annotations', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    calls++; await gate; return route.continue();
  });
  await openSelection(page); await note(page);
  await page.getByRole('textbox', { name: '阅读笔记' }).fill('保存中的内容');
  await page.getByRole('button', { name: '保存笔记' }).click();
  await expect.poll(() => calls).toBe(1);
  await page.getByTestId('react-card-modal-close').click();
  await expect(page.getByTestId('react-card-modal')).toBeVisible();
  await expect(page.getByRole('button', { name: '保存笔记' })).toBeDisabled();
  await expect(page.getByRole('textbox', { name: '阅读笔记' })).toHaveValue('保存中的内容');
  release();
  await expect(page.getByRole('textbox', { name: '阅读笔记' })).toHaveCount(0);
  expect(calls).toBe(1);
});

test('UX18 expanded preview exposes the complete sentence and preserves clipboard equality', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openSelection(page);
  await page.getByRole('button', { name: '整句', exact: true }).click();
  await expect(preview(page)).not.toHaveAttribute('title', 'deterministic');
  const sentence = await preview(page).getAttribute('title');
  await page.getByRole('button', { name: '展开选区全文' }).click();
  const text = preview(page).locator('strong');
  await expect(text).toHaveText(sentence);
  expect(await text.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
  await page.getByRole('button', { name: '复制选区' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(sentence);
  await page.screenshot({ path: 'output/playwright/ux18-full-preview.png' });
  await page.getByRole('button', { name: '原选', exact: true }).click();
  await expect(preview(page)).toHaveAttribute('title', 'deterministic');
  await expect(page.getByRole('button', { name: '收起全文' })).toHaveCount(0);
});

test('UX19 keyboard context actions use the same toolbar for selected text and Japanese tokens', async ({ page }) => {
  await openSelection(page);
  const content = page.getByTestId('react-card-content');
  await content.press('Shift+F10');
  await expect(toolbar(page)).toHaveCount(1);
  await expect(page.locator('.csa-context-menu')).toHaveCount(0);
  await expect(preview(page)).toHaveAttribute('title', 'deterministic');
  await expect(page.getByRole('button', { name: '标记选区' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(toolbar(page)).toHaveCount(0);
  await expect(content).toBeFocused();
  const token = content.locator('.pronunciation-token[data-pronunciation-status="accepted"]').first();
  const surface = await token.getAttribute('data-pronunciation-surface');
  await page.clock.install();
  await token.press('Shift+F10');
  await expect(preview(page)).toHaveAttribute('title', surface);
  await expect(page.getByRole('button', { name: '标记选区' })).toBeFocused();
  // Focus queues a delayed reading. Check again after it would have opened.
  await page.clock.runFor(500);
  await expect(page.getByRole('tooltip', { name: '日语读音' })).toHaveCount(0);
  await expect(page.locator('.csa-context-menu')).toHaveCount(0);
});

test('UX20 browser reload warns about unsaved notes and cancelling preserves the draft', async ({ page }) => {
  await openSelection(page); await note(page);
  const input = page.getByRole('textbox', { name: '阅读笔记' });
  await input.fill('刷新前保护草稿');
  const warning = page.waitForEvent('dialog');
  const reload = page.reload({ timeout: 3000 }).catch(() => null);
  const dialog = await warning;
  expect(dialog.type()).toBe('beforeunload');
  await dialog.dismiss();
  await reload;
  await expect(input).toHaveValue('刷新前保护草稿');
  await input.press('Escape');
  await page.getByRole('button', { name: '放弃修改', exact: true }).click();
});

test('UX21 adding a note to an existing highlight updates it rather than creating a second annotation', async ({ page }) => {
  await openSelection(page);
  await page.getByRole('button', { name: '标记选区' }).click();
  const created = page.waitForResponse((r) => r.url().endsWith('/api/annotations') && r.request().method() === 'POST');
  await page.getByRole('menuitem', { name: '红色重点', exact: true }).click();
  const { annotation } = await (await created).json();
  const mark = page.getByTestId('react-card-content').locator(`[data-annotation-id="${annotation.id}"]`).first();
  await mark.click();
  await note(page);
  await page.getByRole('textbox', { name: '阅读笔记' }).fill('附加到已有标记');
  const updated = page.waitForResponse((r) => r.url().endsWith(`/api/annotations/${annotation.id}`) && r.request().method() === 'PATCH');
  await page.getByRole('button', { name: '保存笔记' }).click();
  const response = await updated;
  expect(response.status()).toBe(200);
  expect((await response.json()).annotation).toMatchObject({ id: annotation.id, noteText: '附加到已有标记', color: 'red' });
  await expect(page.getByRole('textbox', { name: '阅读笔记' })).toHaveCount(0);
  await mark.click();
  await expect(page.getByRole('textbox', { name: '阅读笔记' })).toHaveValue('附加到已有标记');
});

for (const viewport of [{ width: 1440, height: 1000 }, { width: 1024, height: 768 }]) {
  test(`UX22 language confirmation is visible and hit-testable at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    let synthesisRequests = 0;
    await page.route('**/api/selection-tts', (route) => {
      synthesisRequests++;
      return route.fulfill({ status: 503, json: { error: 'Test provider unavailable' } });
    });
    await openSelection(page);
    await page.getByTestId('react-card-content').evaluate((container) => {
      const text = document.createElement('p');
      text.textContent = '纯汉字';
      container.prepend(text);
      text.scrollIntoView({ block: 'center' });
    });
    await selectVisibleText(page, '纯汉字');
    await page.getByRole('button', { name: '朗读选区', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '选择朗读语言' });
    await expect(dialog).toBeVisible();
    for (const label of ['English', '日本語', '取消']) {
      const button = dialog.getByRole('button', { name: label, exact: true });
      await expect(button).toBeInViewport({ ratio: 1 });
      await expect.poll(() => button.evaluate((node) => {
        const box = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      })).toBeTruthy();
    }
    expect(synthesisRequests).toBe(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: '朗读选区', exact: true })).toBeFocused();
    await expect(toolbar(page)).toBeVisible();
  });
}

test('UX23 Escape dismisses a mouse selection before the card', async ({ page }) => {
  await openSelection(page);
  await page.getByTestId('react-card-content').evaluate((node) => node.focus({ preventScroll: true }));
  await expect(toolbar(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(toolbar(page)).toHaveCount(0);
  await expect(page.getByTestId('react-card-modal')).toBeVisible();
  await expect(page.getByTestId('react-card-content')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('react-card-modal')).toHaveCount(0);
});

test('UX24 delete confirmation traps Tab and restores focus without closing the card', async ({ page }) => {
  await openSelection(page);
  await page.getByTestId('card-more-menu-trigger').click();
  await page.getByRole('menuitem', { name: '删除这张卡…' }).click();
  const dialog = page.getByRole('alertdialog', { name: '确认删除卡片' });
  const cancel = dialog.getByRole('button', { name: '取消', exact: true });
  const confirm = dialog.getByRole('button', { name: '确认删除', exact: true });
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(confirm).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(confirm).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('react-card-modal')).toBeVisible();
  await expect(page.getByTestId('card-more-menu-trigger')).toBeFocused();
});

test('UX25 toolbar remeasures the selection when the desktop viewport changes', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openSelection(page);
  const before = await toolbar(page).boundingBox();
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect.poll(() => toolbar(page).evaluate((node) => {
    const selection = window.getSelection();
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    const box = node.getBoundingClientRect();
    const expected = Math.max(8 + box.width / 2, Math.min(window.innerWidth - 8 - box.width / 2, rect.x + rect.width / 2));
    return Math.abs(box.x + box.width / 2 - expected);
  })).toBeLessThan(2);
  const after = await toolbar(page).boundingBox();
  expect(Math.abs(after.x - before.x)).toBeGreaterThan(50);
  await expect(toolbar(page)).toBeInViewport({ ratio: 1 });
});

test('UX26 tabs have roving focus and associated panels; background stays inert', async ({ page }) => {
  await openSelection(page);
  const contentTab = page.getByRole('tab', { name: '学习内容' });
  const intelTab = page.getByRole('tab', { name: '生成信息' });
  await contentTab.focus();
  await page.keyboard.press('ArrowRight');
  await expect(intelTab).toBeFocused();
  await expect(intelTab).toHaveAttribute('aria-selected', 'true');
  await expect(contentTab).toHaveAttribute('tabindex', '-1');
  await expect(page.getByRole('tabpanel', { name: '生成信息' })).toBeVisible();
  for (const tab of [contentTab, intelTab]) {
    expect(await tab.evaluate((node) => document.getElementById(node.getAttribute('aria-controls'))?.getAttribute('role'))).toBe('tabpanel');
  }
  await page.keyboard.press('Home');
  await expect(contentTab).toBeFocused();
  await expect(page.getByRole('tabpanel', { name: '学习内容' })).toBeVisible();
  await page.keyboard.press('End');
  await expect(intelTab).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(contentTab).toBeFocused();
  const isolation = await page.evaluate(() => {
    const modal = document.querySelector('dialog[open], [data-testid="react-card-modal"]');
    const link = [...document.querySelectorAll('a[href]')].find((node) => !modal?.contains(node));
    if (!link) return { found: false, focused: false };
    window.__reviewBackgroundLink = link;
    link.focus();
    return { found: true, focused: document.activeElement === link };
  });
  expect(isolation).toEqual({ found: true, focused: false });
  await page.getByRole('button', { name: '关闭学习卡片' }).click();
  expect(await page.evaluate(() => {
    window.__reviewBackgroundLink?.focus();
    return document.activeElement === window.__reviewBackgroundLink;
  })).toBe(true);
});

for (const unavailable of ['caretRangeFromPoint', 'caretPositionFromPoint']) {
  test(`UX27 right-click word selection works without ${unavailable}`, async ({ page }) => {
    await openSelection(page);
    const hasFallback = await page.evaluate((method) => typeof document[method === 'caretRangeFromPoint' ? 'caretPositionFromPoint' : 'caretRangeFromPoint'] === 'function', unavailable);
    test.skip(!hasFallback, 'This engine has no alternate caret API; UX28 covers its native-menu fallback');
    await page.getByTestId('react-card-content').evaluate((node) => node.focus({ preventScroll: true }));
    await page.keyboard.press('Escape');
    const point = await page.getByTestId('react-card-content').evaluate((container, method) => {
      Object.defineProperty(document, method, { configurable: true, value: undefined });
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const index = (node.textContent || '').indexOf('Playwright');
        if (index < 0 || !node.parentElement.getClientRects().length) continue;
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + 10);
        const rect = range.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      }
      throw new Error('Fixture word not found');
    }, unavailable);
    await page.mouse.click(point.x, point.y, { button: 'right' });
    await expect(preview(page)).toHaveAttribute('title', 'Playwright');
  });
}

test('UX28 missing point APIs leave the native menu and existing selection intact', async ({ page }) => {
  await openSelection(page);
  const result = await page.getByTestId('react-card-content').evaluate((container) => {
    for (const method of ['caretRangeFromPoint', 'caretPositionFromPoint']) {
      Object.defineProperty(document, method, { configurable: true, value: undefined });
    }
    const before = window.getSelection().toString();
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 1, clientY: 1 });
    container.dispatchEvent(event);
    return { before, after: window.getSelection().toString(), prevented: event.defaultPrevented };
  });
  expect(result).toEqual({ before: 'deterministic', after: 'deterministic', prevented: false });
  await expect(toolbar(page)).toBeVisible();
});

test('UX29 deleting the fixture restores page scrolling and background interaction', async ({ page }) => {
  await openSelection(page);
  await page.getByTestId('card-more-menu-trigger').click();
  await page.getByRole('menuitem', { name: '删除这张卡…' }).click();
  await page.getByRole('alertdialog', { name: '确认删除卡片' }).getByRole('button', { name: '确认删除', exact: true }).click();
  await expect(page.getByTestId('react-card-modal')).toHaveCount(0);
  expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden');
  expect(await page.locator('[inert]').count()).toBe(0);
});

test('a late highlight write cannot decorate the next card or close its toolbar', async ({ page, request }) => {
  await enqueueAndWait(request, 'second independent card', 'trilingual');
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/api/annotations', async route => {
    if (route.request().method() === 'POST') await gate;
    await route.continue();
  });
  await openSelection(page);
  const pager = page.getByTestId('card-modal-pagerbar');
  const move = pager.getByRole('button', { name: /^(上一张|下一张)/ });
  const original = await pager.locator('.lesson-card-position').innerText();
  const response = page.waitForResponse(r => r.url().endsWith('/api/annotations') && r.request().method() === 'POST');
  try {
    await page.getByRole('button', { name: '标记选区' }).click();
    await page.getByRole('menuitem', { name: '红色重点', exact: true }).click();
    await expect(page.getByRole('button', { name: '标记选区' })).toBeDisabled();
    await move.click();
    await expect(pager.locator('.lesson-card-position')).not.toHaveText(original);
    await selectVisibleText(page, 'deterministic');
    await expect(page.getByRole('button', { name: '标记选区' })).toBeEnabled();
  } finally {
    release();
  }
  const { annotation } = await (await response).json();
  const mark = page.getByTestId('react-card-content').locator('[data-annotation-id="' + annotation.id + '"]');
  await expect(toolbar(page)).toBeVisible();
  await expect(mark).toHaveCount(0);
  await move.click();
  await expect(pager.locator('.lesson-card-position')).toHaveText(original);
  await expect(mark.first()).toBeVisible();
});

test('a note stays tied to its original version when the highlight changes elsewhere', async ({ page, request }) => {
  await openSelection(page);
  await page.getByRole('button', { name: '标记选区' }).click();
  const created = page.waitForResponse(r => r.url().endsWith('/api/annotations') && r.request().method() === 'POST');
  await page.getByRole('menuitem', { name: '红色重点', exact: true }).click();
  const { annotation } = await (await created).json();
  await page.getByTestId('react-card-content').locator('[data-annotation-id="' + annotation.id + '"]').first().click();
  await note(page);
  const input = page.getByRole('textbox', { name: '阅读笔记' });
  await input.fill('保留我的草稿');
  const url = '/api/annotations/' + annotation.id;
  const other = await request.patch(url, { data: { expectedVersion: annotation.version, color: 'green' } });
  expect(other.status()).toBe(200);
  const save = page.waitForResponse(r => r.url().endsWith(url) && r.request().method() === 'PATCH');
  await page.getByRole('button', { name: '保存笔记' }).click();
  expect((await save).status()).toBe(409);
  await expect(input).toHaveValue('保留我的草稿');
  await expect(page.getByRole('alert')).toContainText('草稿已保留');
  await page.getByRole('button', { name: '关闭学习卡片' }).click();
  await expect(page.getByRole('alertdialog', { name: '笔记尚未保存' })).toBeVisible();
});

test('saving a draft after selecting another phrase keeps the new tools and the original note target', async ({ page }) => {
  await openSelection(page);
  await note(page);
  const input = page.getByRole('textbox', { name: '阅读笔记' });
  await input.fill('只关联原词');
  await selectVisibleText(page, 'Playwright');
  await expect(preview(page)).toHaveAttribute('title', 'Playwright');
  const saved = page.waitForResponse(r => r.url().endsWith('/api/annotations') && r.request().method() === 'POST');
  await page.getByRole('button', { name: '保存笔记' }).click();
  const { annotation } = await (await saved).json();
  expect(annotation.selector.textQuote.exact).toBe('deterministic');
  await expect(input).toHaveCount(0);
  await expect(preview(page)).toHaveAttribute('title', 'Playwright', { timeout: 2500 });
  await expect(toolbar(page).getByRole('button', { name: '复制选区' })).toBeEnabled();

  const mark = page.getByTestId('react-card-content').locator('[data-annotation-id="' + annotation.id + '"]').first();
  await mark.click();
  await expect(input).toHaveValue('只关联原词');
  await input.fill('更新原笔记');
  await selectVisibleText(page, 'Playwright');
  const updated = page.waitForResponse(r => r.url().endsWith('/api/annotations/' + annotation.id) && r.request().method() === 'PATCH');
  await page.getByRole('button', { name: '保存笔记' }).click();
  expect((await updated).ok()).toBe(true);
  await expect(input).toHaveCount(0);
  await expect(preview(page)).toHaveAttribute('title', 'Playwright');
  await mark.click();
  await expect(input).toHaveValue('更新原笔记');
});

for (const phrase of ['Playwright', 'deterministic']) {
  test('a pending note save cannot clear a fresh selection of ' + phrase, async ({ page }) => {
    await openSelection(page);
    await note(page);
    const input = page.getByRole('textbox', { name: '阅读笔记' });
    await input.fill('旧的请求');
    const gate = Promise.withResolvers();
    await page.route('**/api/annotations', async route => {
      if (route.request().method() === 'POST') await gate.promise;
      return route.continue();
    });
    const copy = toolbar(page).getByRole('button', { name: '复制选区' });
    try {
      const pending = page.waitForRequest(r => r.url().endsWith('/api/annotations') && r.method() === 'POST');
      await page.getByRole('button', { name: '保存笔记' }).click();
      await pending;
      await expect(input).toBeDisabled();
      await selectVisibleText(page, phrase);
      await expect(preview(page)).toHaveAttribute('title', phrase);
      await copy.focus();
    } finally {
      gate.resolve();
    }
    await expect(input).toHaveCount(0);
    await expect(preview(page)).toHaveAttribute('title', phrase, { timeout: 2500 });
    await expect(copy).toBeFocused();
    await expect.poll(() => highlightedText(page), { timeout: 3000 }).toBe(phrase);
  });
}

test('a late generation response keeps the newer selection and its tools', async ({ page }) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/api/generation-jobs', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    await gate;
    return route.fulfill({ json: { success: true, job: { id: 999, status: 'queued' }, summary: {} } });
  });
  await openSelection(page);
  const posted = page.waitForRequest(r => r.url().endsWith('/api/generation-jobs') && r.method() === 'POST');
  try {
    await toolbar(page).getByRole('button', { name: '生成卡片' }).click();
    await page.getByRole('menuitem', { name: '三语卡' }).click();
    expect((await posted).postDataJSON()).toMatchObject({
      phrase: 'deterministic', card_type: 'trilingual', source_mode: 'selection',
      source_context: { surface: 'card-modal' },
    });
    await selectVisibleText(page, 'Playwright');
    await expect(preview(page)).toHaveAttribute('title', 'Playwright');
  } finally {
    release();
  }
  await expect(page.locator('.card-selection-toast')).toContainText('已加入生成队列');
  await expect(preview(page)).toHaveAttribute('title', 'Playwright');
  await expect(toolbar(page).getByRole('button', { name: '生成卡片' })).toBeEnabled();
  expect(await page.evaluate(() => window.getSelection().toString())).toBe('Playwright');
});

test('a late lookup cannot replace the new result or its source selection', async ({ page }) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const submissions = [];
  await page.route('**/api/kg/lookups', async route => {
    const body = route.request().postDataJSON();
    submissions.push(body);
    if (body.inputText === 'deterministic') await gate;
    await route.fulfill({ json: { success: true, lookup: {
      point: { canonicalForm: body.inputText, language: body.language },
    } } });
  });
  const panel = page.getByTestId('card-knowledge-inspector');
  const result = panel.getByRole('region', { name: '知识点查询结果' });
  const submit = async phrase => {
    await toolbar(page).getByRole('button', { name: '更多学习操作' }).click();
    await page.getByRole('menuitem', { name: '查知识点' }).click();
    await expect(panel.locator('blockquote')).toHaveText(phrase);
    await panel.getByRole('button', { name: '确认查询' }).click();
  };
  await openSelection(page);
  const first = page.waitForResponse(r => r.url().endsWith('/api/kg/lookups')
    && r.request().postDataJSON().inputText === 'deterministic');
  try {
    await submit('deterministic');
    await expect(panel.getByRole('button', { name: '查询中…' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(toolbar(page).getByRole('button', { name: '更多学习操作' })).toBeFocused();
    await selectVisibleText(page, 'Playwright');
    await submit('Playwright');
    await expect(result).toContainText('Playwright');
  } finally {
    release();
  }
  await (await first).finished();
  await expect(result).toContainText('Playwright');
  expect(submissions.map(body => body.sourceContext.quoteExact)).toEqual(['deterministic', 'Playwright']);
  expect(submissions[0].sourceContext.positionStart).not.toBe(submissions[1].sourceContext.positionStart);
  await page.keyboard.press('Escape');
  await expect(preview(page)).toHaveAttribute('title', 'Playwright');
});

test('library recall resets on paging without changing course preferences', async ({ page, request }) => {
  await enqueueAndWait(request, 'adjacent recall card', 'trilingual');
  await page.addInitScript(() => localStorage.setItem('three-lans:lesson-card-mask-mode', 'ja'));
  await page.goto('/');
  await page.getByTestId('react-file-list').getByRole('button').filter({ hasText: title }).click();
  const modal = page.locator('.react-card-modal');
  const mask = page.getByTestId('card-recall-toggle');
  const zh = page.getByTestId('card-summary').locator('.lang-zh p');
  const ja = page.getByTestId('card-summary').locator('.lang-ja p');
  await expect(zh).toBeVisible();
  await expect(mask).toHaveAttribute('aria-pressed', 'false');
  await mask.click();
  await expect(modal).toHaveAttribute('data-hide-card-zh', 'true');
  await zh.click();
  await expect(zh).toHaveClass(/is-revealed/);
  await page.keyboard.press('h');
  await expect(modal).toHaveAttribute('data-hide-card-ja', 'true');
  await expect(zh).not.toHaveClass(/is-revealed/);
  await ja.click();
  await expect(ja).toHaveClass(/is-revealed/);
  const pager = page.getByTestId('card-modal-pagerbar');
  const old = await pager.locator('.lesson-card-position').innerText();
  await pager.getByRole('button', { name: /^(上一张|下一张)/ }).click();
  await expect(pager.locator('.lesson-card-position')).not.toHaveText(old);
  await expect(ja).toBeVisible();
  await expect(mask).toHaveAttribute('aria-pressed', 'false');
  await expect(ja).not.toHaveClass(/is-revealed/);
  expect(await page.evaluate(() => localStorage.getItem('three-lans:lesson-card-mask-mode'))).toBe('ja');
});
