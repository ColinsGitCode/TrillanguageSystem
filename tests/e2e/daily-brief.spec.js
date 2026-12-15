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
