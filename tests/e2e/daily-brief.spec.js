'use strict';

const { test, expect } = require('@playwright/test');

const SAMPLE_TODAY = {
  format: 'daily-brief/v1',
  date: '2026-12-15',
  timeZone: 'Asia/Tokyo',
  generatedAtUtc: '2026-12-15T00:00:00.000Z',
  title: '安保3文件非核三原则再议与迈阿密G20开幕',
  overview: {
    zh: '中文主线：国会攻防与迈阿密G20首脑外交并行。',
    en: 'English overview: Diet legislative debates and Miami G20 diplomacy advance in parallel.',
  },
  items: [
    {
      id: '01',
      category: '安保',
      headlineZh: '政府研究调整非核三原则表述初案',
      headlineEn: 'Government weighs revising Three Non-Nuclear Principles draft',
      summaryZh: '据NHK报道，政府因党内反对正重新研究初案。',
      summaryEn: 'NHK reports the government is reconsidering its initial draft amid LDP pushback.',
      bbcAngle: 'BBC framed the summit diplomacy around broader security tensions.',
      nhkQuote: {
        ja: '政府は非核三原則の扱いを見直すことを検討しています。',
        reading: 'せいふはひかくさんげんそくのあつかいをみなおすことをけんとうしています。',
        zh: '政府正在研究重新调整非核三原则的处理方式。',
      },
      sources: [
        { outlet: 'NHK', label: 'NHK 政治新闻', url: 'https://news.web.nhk/newsweb/na/nd-20261215de91544' },
        { outlet: 'BBC', label: 'BBC News', url: 'https://www.bbc.co.uk/news/articles/cwe9kepe14mdo' },
      ],
    },
  ],
  bbcDigest: [
    {
      title: "Japanese choose 'storm' as nation's word of the year",
      publishedAt: '2026-12-14 17:17 UTC',
      summaryZh: '日本年度汉字为「嵐」。',
      summaryEn: 'Arashi was chosen as Japan word of the year.',
      url: 'https://www.bbc.com/news/articles/cw7823kyn30xo',
    },
  ],
  vocabulary: [
    {
      ja: '非核三原則',
      reading: 'ひかくさんげんそく',
      en: 'Three Non-Nuclear Principles',
      zh: '非核三原则',
      context: '安保3文件修订讨论焦点',
    },
  ],
  watchNext: [
    { zh: '关注自民党内协调结果。', en: 'Watch upcoming LDP coordination.' },
  ],
};

const SAMPLE_YESTERDAY = {
  ...SAMPLE_TODAY,
  date: '2026-12-14',
  title: '昨日测试时政综述',
};

test('renders bilingual daily brief, switches language/date, and enqueues vocabulary card', async ({ page }) => {
  const enqueued = [];
  await page.route('**/api/briefs/latest', async (route) => {
    await route.fulfill({
      json: {
        success: true,
        brief: SAMPLE_TODAY,
        existingPhrases: [],
        availableDates: ['2026-12-15', '2026-12-14'],
      },
    });
  });
  await page.route('**/api/briefs?*', async (route) => {
    await route.fulfill({
      json: {
        success: true,
        query: '昨日',
        briefs: [{
          date: '2026-12-14',
          title: '昨日测试时政综述',
          overviewZh: '中文主线',
          overviewEn: 'English overview',
          itemCount: 1,
          vocabCount: 1,
          generatedAtUtc: '2026-12-14T00:00:00.000Z',
          matchCount: 1,
          matchSnippet: '昨日测试时政综述',
        }],
      },
    });
  });
  await page.route('**/api/local-glossary/lookup*', async (route) => {
    await route.fulfill({
      json: {
        success: true,
        lookup: {
          status: 'exact',
          query: { text: '非核三原則', language: 'ja', canonicalForm: '非核三原則' },
          gloss: {
            zhGloss: '非核三原则（不拥有、不制造、不运进核武器）',
            sourceKind: 'dictionary',
            confidence: 'high',
            lemma: '非核三原則',
            reading: 'ひかくさんげんそく',
            partOfSpeech: '名詞',
          },
          alternatives: [],
        },
      },
    });
  });
  await page.route('**/api/briefs/2026-12-14', async (route) => {
    await route.fulfill({ json: { success: true, brief: SAMPLE_YESTERDAY, existingPhrases: ['非核三原則'] } });
  });
  await page.route('**/api/tts/selection/prewarm', async (route) => {
    await route.fulfill({ status: 202, json: { success: true, items: [] } });
  });
  await page.route('**/api/generation-jobs', async (route) => {
    if (route.request().method() === 'POST') {
      const payload = route.request().postDataJSON();
      enqueued.push(payload);
      await route.fulfill({
        status: 202,
        json: {
          success: true,
          job: { id: 901, phrase: payload.phrase, status: 'queued', card_type: 'trilingual' },
          summary: { activeCount: 1 },
        },
      });
      return;
    }
    await route.continue();
  });

  await page.goto('/brief');
  await expect(page.getByTestId('daily-brief-page')).toBeVisible();
  await expect(page.getByRole('heading', { name: SAMPLE_TODAY.title })).toBeVisible();
  await expect(page.getByText('English overview: Diet legislative debates')).toBeVisible();
  await expect(page.getByText('BBC 国际视角')).toBeVisible();
  await expect(page.getByText('せいふはひかくさんげんそくのあつかいをみなおすことをけんとうしています。')).toBeVisible();

  await page.getByRole('button', { name: 'English', exact: true }).click();
  await expect(page.getByText('中文主线：国会攻防与迈阿密G20首脑外交并行。')).toBeHidden();
  await expect(page.getByText('English overview: Diet legislative debates')).toBeVisible();

  await page.getByRole('button', { name: '中英双语', exact: true }).click();
  await page.getByRole('button', { name: '注音 开' }).click();
  await expect(page.getByText('せいふはひかくさんげんそくのあつかいをみなおすことをけんとうしています。')).toBeHidden();

  const vocabSection = page.getByRole('region', { name: '今日日英中政治词汇卡' });
  await vocabSection.getByRole('button', { name: '查词 非核三原則' }).click();
  await expect(page.getByTestId('brief-selection-lookup')).toContainText('非核三原则（不拥有、不制造、不运进核武器）');
  await page.getByRole('button', { name: '关闭查词面板' }).click();

  await vocabSection.getByRole('button', { name: '制卡' }).click();
  await expect.poll(() => enqueued.length).toBe(1);
  expect(enqueued[0].phrase).toBe('非核三原則');
  expect(enqueued[0].card_type).toBe('trilingual');

  await page.getByLabel('搜索历史时政综述').fill('昨日');
  await expect(page.getByTestId('brief-search-results')).toContainText('昨日测试时政综述');
  await page.getByTestId('brief-search-results').getByRole('button', { name: /2026-12-14/ }).click();
  await expect(page.getByRole('heading', { name: '昨日测试时政综述' })).toBeVisible();
  await expect(vocabSection.getByRole('button', { name: '已在词库' })).toBeDisabled();
});

test('shows clean empty and disabled states on /brief', async ({ page }) => {
  await page.route('**/api/briefs/latest', async (route) => {
    await route.fulfill({
      status: 404,
      json: { error: '当前工作区未启用每日时政', code: 'DAILY_BRIEF_DISABLED' },
    });
  });

  await page.goto('/brief');
  await expect(page.getByTestId('brief-disabled')).toBeVisible();
});

function silentWav() {
  const samples = 800;
  const bytes = Buffer.alloc(44 + samples * 2);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(36 + samples * 2, 4); bytes.write('WAVE', 8);
  bytes.write('fmt ', 12); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40);
  return bytes;
}

const RUBY_QUOTE = [
  { base: '政府', reading: 'せいふ' },
  'は',
  { base: '非核三原則', reading: 'ひかくさんげんそく' },
  'の',
  { base: '扱', reading: 'あつか' },
  'いを',
  { base: '見直', reading: 'みなお' },
  'すことを',
  { base: '検討', reading: 'けんとう' },
  'しています。',
];

const SAMPLE_WITH_RUBY = {
  ...SAMPLE_TODAY,
  items: [
    { ...SAMPLE_TODAY.items[0], nhkQuote: { ...SAMPLE_TODAY.items[0].nhkQuote, ruby: RUBY_QUOTE } },
    {
      ...SAMPLE_TODAY.items[0],
      id: '02',
      headlineEn: 'Diet debates continue',
      nhkQuote: { ja: '与野党の協議が続いています。', reading: 'よやとうのきょうぎがつづいています。', zh: '朝野协商仍在继续。' },
    },
  ],
  vocabulary: [
    SAMPLE_TODAY.vocabulary[0],
    { ja: '与野党', reading: 'よやとう', en: 'ruling and opposition parties', zh: '朝野各党', context: '国会协商' },
  ],
};

const SAMPLE_OLD = { ...SAMPLE_TODAY, date: '2026-10-01', title: '十月旧期综述' };

async function selectAndRelease(page, selector, pick) {
  await page.evaluate(({ selector: css, pick: mode }) => {
    const host = document.querySelector(css);
    const range = document.createRange();
    if (mode === 'all') range.selectNodeContents(host);
    else range.selectNodeContents(host.firstChild);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    host.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  }, { selector, pick });
}

test('reports existing and queued cards, looks up selections without readings, and keeps old search hits navigable', async ({ page }) => {
  const lookups = [];
  const enqueueReplies = [
    { status: 409, json: { error: 'A card with the same normalized phrase and type already exists', code: 'CARD_DUPLICATE_EXISTS' } },
    { status: 409, json: { error: 'duplicate_active_generation_job' } },
  ];
  await page.route('**/api/briefs/latest', (route) => route.fulfill({
    json: { success: true, brief: SAMPLE_WITH_RUBY, existingPhrases: [], availableDates: ['2026-12-15', '2026-12-14'] },
  }));
  await page.route('**/api/briefs?*', (route) => route.fulfill({
    json: {
      success: true,
      query: '十月',
      briefs: [{
        date: '2026-10-01', title: SAMPLE_OLD.title, overviewZh: '中文', overviewEn: 'English',
        itemCount: 1, vocabCount: 1, generatedAtUtc: '2026-10-01T00:00:00.000Z', matchCount: 1, matchSnippet: SAMPLE_OLD.title,
      }],
    },
  }));
  await page.route('**/api/briefs/2026-10-01', (route) => route.fulfill({ json: { success: true, brief: SAMPLE_OLD, existingPhrases: [] } }));
  await page.route('**/api/briefs/2026-12-14', (route) => route.fulfill({ json: { success: true, brief: SAMPLE_YESTERDAY, existingPhrases: [] } }));
  await page.route('**/api/local-glossary/lookup*', (route) => {
    lookups.push(new URL(route.request().url()).searchParams);
    return route.fulfill({ json: { success: true, lookup: { status: 'miss', gloss: null, alternatives: [] } } });
  });
  await page.route('**/api/tts/selection/prewarm', (route) => route.fulfill({ status: 202, json: { success: true, items: [] } }));
  await page.route('**/api/generation-jobs', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    return route.fulfill(enqueueReplies.shift());
  });

  await page.goto('/brief');
  await expect(page.getByRole('heading', { name: SAMPLE_WITH_RUBY.title })).toBeVisible();
  const vocabRows = page.getByRole('region', { name: '今日日英中政治词汇卡' }).locator('.brief-vocab-row');

  // An existing card and an already-queued job are both told apart in plain words.
  await vocabRows.filter({ hasText: '非核三原則' }).getByRole('button', { name: '制卡' }).click();
  await expect(page.getByTestId('shell-feedback')).toContainText('卡片库里已经有这张三语卡');
  await expect(vocabRows.filter({ hasText: '非核三原則' }).getByRole('button', { name: '已在词库' })).toBeDisabled();
  await vocabRows.filter({ hasText: '与野党' }).getByRole('button', { name: '制卡' }).click();
  await expect(page.getByTestId('shell-feedback')).toContainText('这个词条已经在制卡队列里');
  await expect(vocabRows.filter({ hasText: '与野党' }).getByRole('button', { name: '已入列' })).toBeVisible();

  // With 注音 on, the looked-up text is the sentence itself, not sentence plus furigana.
  const lookupDock = page.getByTestId('brief-selection-lookup');
  await selectAndRelease(page, '[data-testid="brief-story-01"] .brief-quote-ja', 'all');
  await expect(lookupDock.locator('strong')).toHaveText(SAMPLE_TODAY.items[0].nhkQuote.ja);
  await page.getByRole('button', { name: '关闭查词面板' }).click();

  // Kanji alone inside Japanese text is looked up as Japanese.
  await selectAndRelease(page, '[data-testid="brief-story-01"] .brief-quote-ja ruby:nth-of-type(2)', 'first');
  await expect(lookupDock.locator('strong')).toHaveText('非核三原則');
  await expect.poll(() => lookups.some((params) => params.get('text') === '非核三原則' && params.get('language') === 'ja')).toBe(true);
  await page.getByRole('button', { name: '关闭查词面板' }).click();

  // A search hit older than the listed dates stays reachable from the date controls.
  await page.getByLabel('搜索历史时政综述').fill('十月');
  await page.getByTestId('brief-search-results').getByRole('button', { name: /2026-10-01/ }).click();
  await expect(page.getByRole('heading', { name: SAMPLE_OLD.title })).toBeVisible();
  await expect(page.getByLabel('选择时政综述日期')).toHaveValue('2026-10-01');
  await expect(page.getByRole('button', { name: '上一期' })).toBeDisabled();
  await page.getByRole('button', { name: '下一期' }).click();
  await expect(page.getByRole('heading', { name: SAMPLE_YESTERDAY.title })).toBeVisible();
});

test('continuous listening skips a sentence the voice service refuses and plays the rest', async ({ page }) => {
  const spoken = [];
  await page.route('**/api/briefs/latest', (route) => route.fulfill({
    json: { success: true, brief: SAMPLE_WITH_RUBY, existingPhrases: [], availableDates: ['2026-12-15'] },
  }));
  await page.route('**/api/tts/selection/prewarm', (route) => route.fulfill({ status: 202, json: { success: true, items: [] } }));
  await page.route('**/api/tts/selection', (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const { text } = route.request().postDataJSON();
    spoken.push(text);
    if (spoken.length === 1) {
      return route.fulfill({ status: 413, json: { error: '选区不能超过 300 个字符', code: 'SELECTION_TTS_TEXT_TOO_LONG' } });
    }
    return route.fulfill({ status: 200, headers: { 'Content-Type': 'audio/wav', 'X-TTS-Cache': 'HIT' }, body: silentWav() });
  });

  // The test browser has no sound device, so playback is stubbed and "finished" is sent by hand.
  await page.addInitScript(() => {
    window.briefPlayers = [];
    HTMLMediaElement.prototype.play = function play() {
      window.briefPlayers.push(this);
      return Promise.resolve();
    };
  });
  await page.goto('/brief');
  const strip = page.getByTestId('brief-listen-strip');
  await strip.getByRole('button', { name: '英文速听' }).click();
  await expect(strip).toContainText('正在播报 2 / 2');
  await page.evaluate(() => window.briefPlayers.at(-1).dispatchEvent(new Event('ended')));
  await expect(strip).toContainText('有 1 句无法朗读，已跳过');
  expect(spoken).toEqual(['Government weighs revising Three Non-Nuclear Principles draft', 'Diet debates continue']);
});
