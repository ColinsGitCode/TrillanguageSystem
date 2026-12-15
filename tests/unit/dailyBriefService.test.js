'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  briefEnabled,
  enrichBriefRuby,
  isValidBriefDate,
  listBriefs,
  parseRubyHtmlToSegments,
  readBrief,
  readLatestBrief,
  searchBriefs,
  validateBrief,
  writeBriefAtomic,
} = require('../../services/dailyBrief/dailyBriefService');

function makeBrief(date = '2026-12-15', overrides = {}) {
  return {
    format: 'daily-brief/v1',
    date,
    timeZone: 'Asia/Tokyo',
    generatedAtUtc: '2026-12-15T02:00:00.000Z',
    title: '安保3文件非核三原则讨论与迈阿密G20开幕',
    overview: {
      zh: '日本政坛今日聚焦安保3文件修订、国会法案攻防与迈阿密G20首脑外交。',
      en: 'Japan politics today centers on security document revisions, Diet debates, and the Miami G20 summit.',
    },
    items: [
      {
        id: '01',
        category: '安保',
        headlineZh: '政府研究调整安保3文件非核三原则表述方案',
        headlineEn: 'Government weighs revising Three Non-Nuclear Principles draft',
        summaryZh: '据NHK报道，政府因自民党内部反对正重新审视初案。',
        summaryEn: 'NHK reports the government is reconsidering its draft amid LDP pushback.',
        nhkQuote: {
          ja: '政府は非核三原則の扱いを見直すことを検討しています。',
          reading: 'せいふはひかくさんげんそくのあつかいをみなおすことをけんとうしています。',
          zh: '政府正在研究重新调整非核三原则的处理方式。',
          ruby: [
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
          ],
        },
        sources: [
          { outlet: 'NHK', label: 'NHK 政治新闻', url: 'https://news.web.nhk/newsweb/na/nd-20261215de91544' },
        ],
      },
    ],
    bbcDigest: [
      {
        title: "Japanese choose 'storm' as nation's word of the year",
        publishedAt: '2026-12-14 17:17 UTC',
        summaryZh: '日本公布年度汉字「嵐」。',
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
        context: '安保3文件修订焦点',
      },
    ],
    watchNext: [
      { zh: '关注自民党内协调结果。', en: 'Watch upcoming LDP coordination.' },
    ],
    ...overrides,
  };
}

test('dailyBriefService validates calendar dates and owner enablement', () => {
  assert.equal(isValidBriefDate('2026-12-15'), true);
  assert.equal(isValidBriefDate('2026-02-30'), false);
  assert.equal(isValidBriefDate('../2026-12-15'), false);
  assert.equal(briefEnabled({ mode: 'owner' }, {}), true);
  assert.equal(briefEnabled({ mode: 'owner' }, { DAILY_BRIEF_ENABLED: '0' }), false);
  assert.equal(briefEnabled({ mode: 'sandbox' }, {}), false);
});

test('dailyBriefService rejects unsafe URLs and mismatched ruby segments', () => {
  assert.throws(() => validateBrief(makeBrief('2026-12-15', {
    items: [
      {
        ...makeBrief().items[0],
        sources: [{ outlet: 'NHK', label: 'Bad', url: 'javascript:alert(1)' }],
      },
    ],
  })), /INVALID_BRIEF|Invalid/);

  assert.throws(() => validateBrief(makeBrief('2026-12-15', {
    items: [
      {
        ...makeBrief().items[0],
        nhkQuote: {
          ...makeBrief().items[0].nhkQuote,
          ruby: [{ base: '政府', reading: 'せいふ' }, 'mismatch'],
        },
      },
    ],
  })), /match quote text/);
});

test('dailyBriefService writes atomically, sorts newest first, and ignores corrupted siblings', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'three-lans-brief-'));
  try {
    await writeBriefAtomic(dir, makeBrief('2026-12-14', { title: '昨日综述' }));
    await writeBriefAtomic(dir, makeBrief('2026-12-15', { title: '今日综述' }));
    await fs.writeFile(path.join(dir, '2026-12-13.json'), '{bad json', 'utf8');

    const list = await listBriefs(dir);
    assert.deepEqual(list.map((b) => b.date), ['2026-12-15', '2026-12-14']);

    const latest = await readLatestBrief(dir);
    assert.equal(latest.date, '2026-12-15');
    assert.equal(latest.title, '今日综述');

    const exact = await readBrief(dir, '2026-12-14');
    assert.equal(exact.title, '昨日综述');
    assert.equal(await readBrief(dir, '2026-12-10'), null);

    const hits = await searchBriefs(dir, '昨日综述');
    assert.equal(hits.length, 1);
    assert.equal(hits[0].date, '2026-12-14');
    assert.ok(hits[0].matchCount >= 1);
    assert.ok(hits[0].matchSnippet.includes('昨日综述'));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('dailyBriefService parses valid ruby HTML and skips malformed segments safely', async () => {
  const ja = '政府は非核三原則を検討。';
  const html = '<ruby>政府<rt>せいふ</rt></ruby>は<ruby>非核三原則<rt>ひかくさんげんそく</rt></ruby>を<ruby>検討<rt>けんとう</rt></ruby>。';
  const segments = parseRubyHtmlToSegments(html, ja);
  assert.equal(segments.length, 6);
  assert.deepEqual(segments[0], { base: '政府', reading: 'せいふ' });
  assert.equal(parseRubyHtmlToSegments('<ruby>政府<rt>BAD</rt></ruby>', '政府'), undefined);

  const brief = makeBrief('2026-12-15');
  delete brief.items[0].nhkQuote.ruby;
  brief.items[0].nhkQuote.ja = ja;
  const enriched = await enrichBriefRuby(brief, async () => html);
  assert.equal(enriched.items[0].nhkQuote.ruby.length, 6);
});

test('dailyBriefService treats a null or blank BBC angle as absent but rejects a non-text one', () => {
  for (const bbcAngle of [null, '', '   ']) {
    const validated = validateBrief(makeBrief('2026-12-15', { items: [{ ...makeBrief().items[0], bbcAngle }] }));
    assert.equal('bbcAngle' in validated.items[0], false, `bbcAngle ${JSON.stringify(bbcAngle)}`);
  }
  const kept = validateBrief(makeBrief('2026-12-15', { items: [{ ...makeBrief().items[0], bbcAngle: '  BBC view  ' }] }));
  assert.equal(kept.items[0].bbcAngle, 'BBC view');
  assert.throws(() => validateBrief(makeBrief('2026-12-15', { items: [{ ...makeBrief().items[0], bbcAngle: 42 }] })), /BBC angle/);
});

test('dailyBriefService skips damaged newest files before counting, so latest and limits still find valid briefs', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'three-lans-brief-damaged-'));
  try {
    await writeBriefAtomic(dir, makeBrief('2026-12-12', { title: '十二日' }));
    await writeBriefAtomic(dir, makeBrief('2026-12-13', { title: '十三日' }));
    await fs.writeFile(path.join(dir, '2026-12-14.json'), '{bad json', 'utf8');
    await fs.writeFile(path.join(dir, '2026-12-15.json'), JSON.stringify({ format: 'daily-brief/v1', date: '2026-12-15' }), 'utf8');

    assert.deepEqual((await listBriefs(dir, { limit: 1 })).map((b) => b.date), ['2026-12-13']);
    assert.deepEqual((await listBriefs(dir, { limit: 2 })).map((b) => b.date), ['2026-12-13', '2026-12-12']);
    const latest = await readLatestBrief(dir);
    assert.equal(latest.date, '2026-12-13');
    assert.equal(latest.title, '十三日');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
