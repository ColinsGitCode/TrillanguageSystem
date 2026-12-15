'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  findQuotedNhkItem,
  stripInvalidUrls,
  synthesizeBriefWithDeepSeek,
} = require('../../scripts/brief/generateDailyBrief');

const NHK_ITEMS = [
  { title: '首相 年内の補正予算成立目指す', link: 'https://news.web.nhk/newsweb/na/nd-1', description: '首相は年内の補正予算成立を目指す考えを示しました。' },
  { title: '与野党 国会会期末で協議', link: 'https://news.web.nhk/newsweb/na/nd-2', description: '与野党の協議が続いています。会期末が近づいています。' },
];
const ALLOWED = new Set(NHK_ITEMS.map((item) => item.link).concat('https://www.bbc.com/news/articles/real'));

function story(id, quote, sources) {
  return { id, nhkQuote: { ja: quote }, sources };
}

test('stripInvalidUrls keeps feed URLs, traces invented ones to the quoted NHK item, and drops untraceable stories', () => {
  const { brief, dropped } = stripInvalidUrls({
    items: [
      story('01', '首相は年内の補正予算成立を目指す考えを示しました。', [{ outlet: 'NHK', label: 'NHK', url: 'https://news.web.nhk/newsweb/na/nd-1' }]),
      story('02', '与野党の協議が続いています。', [{ outlet: 'NHK', label: 'NHK', url: 'https://news.web.nhk/invented' }]),
      story('03', 'どのフィードにもない文です。', [{ outlet: 'NHK', label: 'NHK', url: 'https://news.web.nhk/invented-too' }]),
    ],
    bbcDigest: [
      { url: 'https://www.bbc.com/news/articles/real' },
      { url: 'https://www.bbc.com/news/articles/made-up' },
    ],
  }, ALLOWED, NHK_ITEMS);

  assert.deepEqual(brief.items.map((item) => item.id), ['01', '02']);
  assert.equal(brief.items[0].sources[0].url, 'https://news.web.nhk/newsweb/na/nd-1');
  // Story 02 cited an invented URL; it now points at the NHK item it actually quotes, not the first feed item.
  assert.deepEqual(brief.items[1].sources, [{ outlet: 'NHK', label: 'NHK 政治新闻', url: 'https://news.web.nhk/newsweb/na/nd-2' }]);
  assert.deepEqual(dropped, ['03']);
  assert.deepEqual(brief.bbcDigest.map((entry) => entry.url), ['https://www.bbc.com/news/articles/real']);
});

test('findQuotedNhkItem ignores punctuation and spacing differences and refuses very short quotes', () => {
  assert.equal(findQuotedNhkItem(story('x', '与野党の協議が 続いています', []), NHK_ITEMS).link, 'https://news.web.nhk/newsweb/na/nd-2');
  assert.equal(findQuotedNhkItem(story('x', '首相', []), NHK_ITEMS), null);
});

test('synthesizeBriefWithDeepSeek goes through the injected JSON client and returns a validated, grounded brief', async () => {
  const previousKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'test-key-not-real';
  const prompts = [];
  const model = {
    title: '测试标题',
    overview: { zh: '中文概览', en: 'English overview' },
    items: [{
      id: '01', category: '内政', headlineZh: '国会协商', headlineEn: 'Diet talks continue',
      summaryZh: '据NHK报道。', summaryEn: 'NHK reports.', bbcAngle: null,
      nhkQuote: { ja: '与野党の協議が続いています。', reading: 'よやとうのきょうぎがつづいています。', zh: '朝野协商仍在继续。', ruby: ['bad'] },
      sources: [{ outlet: 'NHK', label: 'NHK', url: 'https://news.web.nhk/invented' }],
    }],
    bbcDigest: [],
    vocabulary: [{ ja: '与野党', reading: 'よやとう', en: 'ruling and opposition parties', zh: '朝野各党', context: '国会' }],
    watchNext: [{ zh: '关注表决。', en: 'Watch the vote.' }],
  };
  try {
    const brief = await synthesizeBriefWithDeepSeek('2026-12-15', {
      nhkPolitics: NHK_ITEMS, bbcAsia: [], bbcWorld: [], bbcJapan: [],
    }, {
      generateJson: async (prompt) => {
        prompts.push(prompt);
        return { text: JSON.stringify(model) };
      },
    });
    assert.equal(prompts.length, 1);
    assert.match(prompts[0], /JSON/);
    assert.equal(brief.format, 'daily-brief/v1');
    assert.equal(brief.date, '2026-12-15');
    assert.equal('bbcAngle' in brief.items[0], false);
    assert.equal(brief.items[0].nhkQuote.ruby, undefined);
    assert.equal(brief.items[0].sources[0].url, 'https://news.web.nhk/newsweb/na/nd-2');
  } finally {
    if (previousKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = previousKey;
  }
});
