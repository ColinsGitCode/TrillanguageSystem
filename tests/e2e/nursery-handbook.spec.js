'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { test, expect } = require('@playwright/test');
const { swipeCard } = require('./fixtures/cardSwipe');
const { resetServerState } = require('./fixtures/resetServerState');
const { inspect, change } = require('../../scripts/handbooks/lessonPack');

// startE2EServer.sh points TEXTBOOK_SOURCE_ROOT here, and the reader opens lessons on every
// request, so publishing into it needs no restart. The lesson is synthetic: real handbook
// content stays outside Git.
const root = path.resolve(__dirname, '../..');
const sourceRoot = path.join(root, '.tmp/e2e/textbook-source');
const packDir = path.join(root, '.tmp/e2e/nursery-pack');
const slug = 'e2e-pickup';
const title = '接送寒暄（测试课）';

function silentWav(samples) {
  const b = Buffer.alloc(44 + samples * 2);
  b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(24000, 24); b.writeUInt32LE(48000, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(samples * 2, 40);
  return b;
}

const units = [
  {
    id: 'morning-01', topic: '早上', cue: '早上好，今天也拜托了',
    ja: 'おはようございます。今日もよろしくお願いします。',
    reading: 'おはようございます。きょうもよろしくおねがいします。',
    parallel: { en: 'Good morning. Thank you for today.', ruby: ['おはようございます。', { base: '今日', reading: 'きょう' },
      'もよろしくお', { base: '願', reading: 'ねが' }, 'いします。'] },
    note: '早上送孩子时的寒暄。', speaker: 'parent',
    fullCard: {
      title: '早上的寒暄', point: '见面先问好，再说拜托。', structure: '「おはようございます」：早上好',
      scene: '早上把孩子交给老师时。', usage: '先问好，再说今天也拜托了。',
      mistakes: ['傍晚见面不说おはようございます。'],
      examples: [{ id: 'morning-01', zh: '早上好，今天也拜托了' }, { id: 'evening-02', zh: '今天也谢谢您了' }],
    },
  },
  {
    id: 'evening-02', topic: '傍晚', cue: '今天也谢谢您了', ja: '今日もありがとうございました。',
    parallel: { en: 'Thank you for today.', ruby: [{ base: '今日', reading: 'きょう' }, 'もありがとうございました。'] },
    reading: 'きょうもありがとうございました。', note: '傍晚接孩子时的道谢。', speaker: 'parent',
    fullCard: {
      title: '傍晚的寒暄', point: '离开前道谢。', structure: '「ありがとうございました」：谢谢您了',
      scene: '傍晚接孩子时。', usage: '离开前表达感谢。', mistakes: ['傍晚不用早上的问候。'],
      examples: [{ id: 'evening-02', zh: '今天也谢谢您了' }, { id: 'morning-01', zh: '早上好，今天也拜托了' }],
    },
  },
];

async function publishLesson() {
  await fs.rm(packDir, { recursive: true, force: true });
  await fs.mkdir(path.join(packDir, 'audio'), { recursive: true });
  const lessonUnits = [];
  for (const unit of units) {
    const audio = {};
    for (const [speed, samples] of [['normal', 2400], ['slow', 3600], ['en', 2200]]) {
      const bytes = silentWav(samples);
      await fs.writeFile(path.join(packDir, 'audio', `${unit.id}-${speed}.wav`), bytes);
      audio[speed] = { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    }
    lessonUnits.push({ kind: '表达', ...unit, audio });
  }
  await fs.writeFile(path.join(packDir, 'lesson.json'), JSON.stringify({
    format: 'nursery-lesson/v1', slug, title, intro: '一课合成的寒暄，用来检查保育园手册页面。', order: 1, units: lessonUnits,
  }));
  const { digest } = await inspect(packDir);
  const active = path.join(sourceRoot, 'personal-handbooks/nursery/library-v1/active', `${slug}.json`);
  const current = await fs.readFile(active, 'utf8').then(JSON.parse).catch(() => null);
  if (current?.digest !== digest) await change('publish', sourceRoot, slug, digest, packDir);
}

// The handbook pages allow only hashed inline scripts; any refusal or script error fails the test.
function watchPage(page) {
  const problems = [];
  page.on('console', (message) => {
    if (/Content Security Policy|Refused to/iu.test(message.text())) problems.push(message.text());
  });
  page.on('pageerror', (error) => problems.push(error.message));
  return problems;
}

test.beforeAll(publishLesson);

test.beforeEach(async ({ request }) => {
  await resetServerState(request);
});

test('catalog, lesson and saved list run their scripts under the strict page policy', async ({ page }) => {
  const problems = watchPage(page);
  await page.goto('/handbook/nursery/lessons');
  await expect(page.getByRole('heading', { level: 1, name: '保育园日语' })).toBeVisible();
  await page.getByRole('link', { name: title, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/handbook/nursery/lessons/${slug}$`, 'u'));
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  // The player script adds the whole-lesson bar.
  await expect(page.locator('.lesson-sequence')).toBeVisible();

  const unit = page.locator('details#item-evening-02');
  await unit.locator('summary').click();
  await expect(unit.locator('ruby rt')).toHaveText('きょう');
  await expect(unit.locator('[lang="en"]')).toHaveText('Thank you for today.');

  const clip = page.waitForResponse((response) => (
    response.url().includes(`/handbook/nursery/lessons/${slug}/audio/`)
    && response.url().endsWith('/evening-02-normal.wav')
  ));
  await unit.getByRole('button', { name: '朗读：正常 1.0×' }).click();
  expect([200, 206]).toContain((await clip).status());

  await unit.getByRole('button', { name: '还想练' }).click();
  await expect(unit.locator('.mark-action [role=status]')).toHaveText('已加入清单');
  await expect(unit.getByRole('button', { name: '已标记 · 取消' })).toHaveAttribute('aria-pressed', 'true');

  await page.goto('/handbook/nursery/saved');
  await expect(page.locator('[data-saved-count]')).toHaveText('1');
  await expect(page.getByRole('link', { name: '今天也谢谢您了', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '已标记 · 取消' }).click();
  await expect(page.locator('[data-saved-count]')).toHaveText('0');
  await expect(page.locator('[data-empty]')).toBeVisible();
  await expect(page.locator('[data-return]')).toBeFocused();
  expect(problems).toEqual([]);
});

test('a learning-card link opens the full card reader in a dialog and returns focus on close', async ({ page }) => {
  const problems = watchPage(page);
  await page.goto(`/handbook/nursery/lessons/${slug}`);
  const open = page.getByRole('link', { name: '打开学习卡：早上好，今天也拜托了' });
  await open.click();
  const dialog = page.getByRole('dialog', { name: '完整学习卡' });
  await expect(dialog).toBeVisible();
  const card = page.frameLocator('dialog.lesson-card-overlay iframe');
  await expect(card.getByText('早上的寒暄').first()).toBeVisible();
  const lead = card.getByRole('group', { name: '这一句', exact: true });
  const related = card.getByRole('group', { name: '例句1', exact: true });
  await expect(lead.locator('ruby rt')).toHaveText(['きょう', 'ねが']);
  await expect(related.locator('ruby rt')).toHaveText('きょう');
  await expect(lead.locator('[lang="en"]')).toHaveText('Good morning. Thank you for today.');
  await expect(related.locator('[lang="en"]')).toHaveText('Thank you for today.');
  const toggle = card.getByRole('switch', { name: '显示注音' });
  await toggle.click();
  await expect(related.locator('rt')).toBeHidden();
  await expect(lead.locator('rt').first()).toBeHidden();
  await toggle.click();
  await expect(lead.locator('rt').first()).toBeVisible();
  const englishClip = page.waitForResponse(r => r.url().endsWith('/evening-02-en.wav'));
  await related.getByRole('button', { name: '例句1：英语朗读' }).click();
  expect([200, 206]).toContain((await englishClip).status());
  await related.locator('ruby').first().evaluate(ruby => {
    const range = document.createRange();
    range.selectNodeContents(ruby);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    ruby.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
  });
  await expect(card.getByTestId('card-selection-preview').locator('strong')).toHaveText('今日');
  await card.getByRole('button', { name: '关闭学习卡片' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();
  expect(problems).toEqual([]);
});

test('lesson controls page without library reads and leave selected text alone', async ({ page }) => {
  const problems = watchPage(page);
  const libraryRequests = [];
  page.on('request', req => {
    const url = new URL(req.url());
    if (/^\/api\/(folders|records|card-reader|annotations)(\/|$)/.test(url.pathname)) libraryRequests.push(url.pathname);
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/lesson-card/' + slug + '/morning-01');
  const position = page.locator('.lesson-card-position');
  const lead = page.getByRole('group', { name: '这一句', exact: true });
  await expect(position).toHaveText('第 1 / 2 句');
  await expect(page.locator('.react-card-renderer')).toHaveAttribute('data-card-type', 'lesson');
  await expect(page.getByRole('button', { name: /删除卡片/ })).toHaveCount(0);
  await page.keyboard.press('r');
  await expect(lead.locator('rt').first()).toBeHidden();
  await page.keyboard.press('r');
  await expect(lead.locator('rt').first()).toBeVisible();
  await page.keyboard.press('h');
  await expect(page.locator('.react-card-modal')).toHaveAttribute('data-hide-lesson-zh', 'true');
  await lead.locator('ruby').first().evaluate(node => window.getSelection().selectAllChildren(node));
  await swipeCard(lead, -110);
  await page.keyboard.press('ArrowRight');
  await expect(position).toHaveText('第 1 / 2 句');
  await page.evaluate(() => window.getSelection().removeAllRanges());
  await page.keyboard.press('ArrowRight');
  await expect(position).toHaveText('第 2 / 2 句');
  await expect(lead.locator('[lang="en"]')).toHaveText('Thank you for today.');
  await swipeCard(lead, 110);
  await expect(position).toHaveText('第 1 / 2 句');
  await expect(lead.locator('ruby rt')).toHaveText(['きょう', 'ねが']);
  expect(libraryRequests).toEqual([]);
  expect(problems).toEqual([]);
});

test('saved lesson entry keeps its scope through summary, prompt and alternate example', async ({ page }) => {
  await page.goto('/handbook/nursery/lessons/' + slug);
  const unit = page.locator('details#item-morning-01');
  await unit.locator('summary').click();
  await unit.getByRole('button', { name: '还想练' }).click();
  await expect(unit.locator('.mark-action [role=status]')).toHaveText('已加入清单');
  await page.goto('/handbook/nursery/saved');
  const summary = page.waitForResponse(r => r.url().endsWith('/api/sentence-practice/saved-summary?scope=nursery'));
  await page.locator('.saved-practice-link').click();
  expect((await (await summary).json()).saved).toMatchObject({ enabled: true, ja: 1, en: 1 });
  await page.getByRole('button', { name: '英语', exact: true }).click();
  const prompt = page.waitForRequest(req => req.url().endsWith('/api/sentence-practice/prompts'));
  await page.getByRole('button', { name: '开始练习' }).click();
  expect((await prompt).postDataJSON()).toMatchObject({ source: 'saved', scope: 'nursery', language: 'en' });
  await expect(page.getByRole('heading', { name: units[0].cue })).toBeVisible();
  await page.getByRole('textbox', { name: '你的作答' }).fill('Good morning!');
  await page.getByRole('button', { name: '提交作答' }).click();
  await page.getByRole('button', { name: /换个场景/ }).click();
  await expect(page.getByRole('heading', { name: units[1].cue })).toBeVisible();
});

test('shadow playback repeats only the lead and cancels pending audio on paging', async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => {
    window.plays = [];
    window.Audio = class extends EventTarget {
      constructor(src) { super(); this.src = src; }
      play() { window.plays.push(this.src); window.playing = this; return Promise.resolve(); }
      pause() { window.playing = null; }
      removeAttribute() {}
      load() {}
    };
  });
  await page.goto('/lesson-card/' + slug + '/morning-01');
  const position = page.locator('.lesson-card-position');
  const count = () => page.evaluate(() => window.plays.length);
  const end = () => page.evaluate(() => window.playing.dispatchEvent(new Event('ended')));
  await expect(position).toHaveText('第 1 / 2 句');
  await page.keyboard.press('l');
  await page.keyboard.press('s');
  await expect.poll(count).toBe(1);
  await end();
  await expect(page.locator('.audio-btn.is-waiting')).toHaveCount(1);
  await page.clock.fastForward(1900);
  expect(await count()).toBe(2);
  await end();
  await page.getByRole('button', { name: '例句1：英语朗读' }).click();
  await expect.poll(count).toBe(3);
  await end();
  await page.clock.fastForward(2000);
  expect(await count()).toBe(3);
  await page.keyboard.press('e');
  await expect.poll(count).toBe(4);
  await end();
  await expect(page.locator('.audio-btn.is-waiting')).toHaveCount(1);
  await page.keyboard.press('ArrowRight');
  await expect(position).toHaveText('第 2 / 2 句');
  await page.clock.fastForward(2000);
  expect(await count()).toBe(4);
  await expect(page.getByRole('button', { name: '开启单句跟读循环' })).toBeVisible();
  await page.keyboard.press('s');
  await expect.poll(count).toBe(5);
  await page.keyboard.press('ArrowLeft');
  await expect(position).toHaveText('第 1 / 2 句');
  await expect.poll(() => page.evaluate(() => window.playing === null)).toBe(true);
});

test('the first arrow key works as soon as the lesson is readable', async ({ page }) => {
  // A separately deferred pager used to consume the key before its link existed.
  const gate = Promise.withResolvers();
  await page.route(/\/assets\/CardModalPager-[^/]+\.js$/u, async route => {
    await gate.promise;
    return route.continue();
  });
  try {
    await page.goto('/lesson-card/' + slug + '/morning-01');
    await expect(page.getByRole('group', { name: '这一句', exact: true })).toBeVisible();
    await page.keyboard.press('ArrowRight');
  } finally {
    gate.resolve();
  }
  await expect(page.locator('.lesson-card-position')).toHaveText('第 2 / 2 句');
  await expect(page).toHaveURL(/\/evening-02$/u);
});

test('paging aborts the pending prefetch and releases completed audio blobs', async ({ page }) => {
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    window.prefetchTest = { created: [], revoked: [], pending: false, aborted: false };
    URL.createObjectURL = blob => {
      const url = create(blob);
      if (blob.type === 'audio/wav') window.prefetchTest.created.push(url);
      return url;
    };
    URL.revokeObjectURL = url => {
      window.prefetchTest.revoked.push(url);
      revoke(url);
    };
    window.fetch = (url, options) => {
      if (!String(url).endsWith('/morning-01-slow.wav')) return fetch(url, options);
      window.prefetchTest.pending = true;
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => {
          window.prefetchTest.aborted = true;
          reject(options.signal.reason);
        }, { once: true });
      });
    };
  });
  await page.goto('/lesson-card/' + slug + '/morning-01');
  const lead = page.getByRole('group', { name: '这一句', exact: true });
  const state = () => page.evaluate(() => window.prefetchTest);
  await lead.getByRole('button', { name: /正常朗读/ }).hover();
  await expect.poll(async () => (await state()).created.length).toBe(1);
  await lead.getByRole('button', { name: /慢速朗读/ }).hover();
  await expect.poll(async () => (await state()).pending).toBe(true);
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.lesson-card-position')).toHaveText('第 2 / 2 句');
  await expect.poll(async () => (await state()).aborted).toBe(true);
  const { created, revoked } = await state();
  expect(revoked).toContain(created[0]);
});

test('course recall persists across cards but revealed lines and practice marks stay local to one sentence', async ({ page }) => {
  const problems = watchPage(page);
  await page.goto('/lesson-card/' + slug + '/morning-01');
  const modal = page.locator('.react-card-modal');
  const lead = page.getByRole('group', { name: '这一句', exact: true });
  const zh = lead.locator('.lesson-lead-zh');
  const mark = page.getByRole('button', { name: /标记.*还想练/ });
  await expect(zh).toBeVisible();
  await expect(mark).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('m');
  await expect(mark).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: /自测遮罩：关闭/ }).click();
  await zh.click();
  await expect(zh).toHaveClass(/is-revealed/);
  await expect(page.getByRole('group', { name: '例句1' }).locator('.lesson-lead-zh')).not.toHaveClass(/is-revealed/);
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.lesson-card-position')).toHaveText('第 2 / 2 句');
  await expect(modal).toHaveAttribute('data-hide-lesson-zh', 'true');
  await expect(zh).not.toHaveClass(/is-revealed/);
  await expect(mark).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('h');
  await expect(modal).toHaveAttribute('data-hide-lesson-ja', 'true');
  await page.reload();
  await expect(modal).toHaveAttribute('data-hide-lesson-ja', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('.lesson-card-position')).toHaveText('第 1 / 2 句');
  await expect(mark).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('m');
  await expect(mark).toHaveAttribute('aria-pressed', 'false');
  expect(problems).toEqual([]);
});

test('saved reader links and keyboard paging preserve saved scope without growing history', async ({ page }) => {
  await page.goto('/lesson-card/' + slug + '/morning-01');
  const mark = page.getByRole('button', { name: /标记.*还想练/ });
  for (const n of [1, 2]) {
    await expect(page.locator('.lesson-card-position')).toHaveText('第 ' + n + ' / 2 句');
    await mark.click();
    await expect(mark).toHaveAttribute('aria-pressed', 'true');
    if (n === 1) await page.keyboard.press('ArrowRight');
  }
  await page.goto('/lesson-card/' + slug + '/morning-01?from=saved');
  const nav = page.getByRole('navigation', { name: '还想练学习卡' });
  const position = nav.locator('.lesson-card-position');
  await expect(position).toHaveText(/还想练 · 第 [12] \/ 2 句/);
  const first = await position.textContent();
  const forward = first.includes('第 1');
  const historyLength = await page.evaluate(() => history.length);
  const link = nav.getByRole('link');
  await expect(link).toHaveAttribute('href', '/lesson-card/' + slug + '/evening-02?from=saved');
  await link.click();
  await expect(position).not.toHaveText(first);
  await expect(page).toHaveURL(/evening-02\?from=saved$/);
  await page.keyboard.press(forward ? 'ArrowLeft' : 'ArrowRight');
  await expect(position).toHaveText(first);
  await expect(page).toHaveURL(/morning-01\?from=saved$/);
  expect(await page.evaluate(() => history.length)).toBe(historyLength);
});
