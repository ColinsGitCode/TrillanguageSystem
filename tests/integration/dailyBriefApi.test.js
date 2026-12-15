'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { createDailyBriefRouter } = require('../../routes/dailyBrief');
const { writeBriefAtomic } = require('../../services/dailyBrief/dailyBriefService');

function sampleBrief(date) {
  return {
    format: 'daily-brief/v1',
    date,
    timeZone: 'Asia/Tokyo',
    generatedAtUtc: `${date}T00:00:00.000Z`,
    title: `测试时政综述 ${date}`,
    overview: { zh: '中文概览', en: 'English overview' },
    items: [
      {
        id: '01',
        category: '内政',
        headlineZh: '国会法案审议进展',
        headlineEn: 'Diet bill debate progresses',
        summaryZh: '据NHK报道，与野党展开审议。',
        summaryEn: 'NHK reports ruling and opposition lawmakers debated bills.',
        nhkQuote: {
          ja: '与野党の協議が続いています。',
          reading: 'よやとうのきょうぎがつづいています。',
          zh: '执政党与在野党的协商仍在继续。',
        },
        sources: [{ outlet: 'NHK', label: 'NHK 政治新闻', url: 'https://news.web.nhk/newsweb/na/nd-test' }],
      },
    ],
    bbcDigest: [],
    vocabulary: [
      { ja: '与野党', reading: 'よやとう', en: 'ruling and opposition parties', zh: '朝野各党', context: '国会协商' },
    ],
    watchNext: [{ zh: '关注下周表决。', en: 'Watch next week vote.' }],
  };
}

async function startServer(policy, root, extra = {}) {
  const app = express();
  app.use(createDailyBriefRouter(policy, { env: { DAILY_BRIEF_ROOT: root, DAILY_BRIEF_ENABLED: '1' }, ...extra }));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('GET /api/briefs serves latest, list, and date endpoints in owner mode and hides in sandbox mode', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'three-lans-brief-api-'));
  await writeBriefAtomic(dir, sampleBrief('2026-12-14'));
  await writeBriefAtomic(dir, sampleBrief('2026-12-15'));

  const ownerSrv = await startServer({ mode: 'owner' }, dir, {
    findExistingPhrases: (phrases) => phrases.filter((p) => p === '与野党'),
    annotateRuby: async () => '<ruby>与野党<rt>よやとう</rt></ruby>の<ruby>協議<rt>きょうぎ</rt></ruby>が<ruby>続<rt>つづ</rt></ruby>いています。',
  });
  const sandboxSrv = await startServer({ mode: 'sandbox' }, dir);
  try {
    const listRes = await fetch(`${ownerSrv.baseUrl}/api/briefs`);
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get('cache-control'), 'private, no-store');
    const listBody = await listRes.json();
    assert.deepEqual(listBody.briefs.map((b) => b.date), ['2026-12-15', '2026-12-14']);

    const searchRes = await fetch(`${ownerSrv.baseUrl}/api/briefs?q=${encodeURIComponent('2026-12-14')}`);
    assert.equal(searchRes.status, 200);
    const searchBody = await searchRes.json();
    assert.deepEqual(searchBody.briefs.map((b) => b.date), ['2026-12-14']);

    const latestRes = await fetch(`${ownerSrv.baseUrl}/api/briefs/latest`);
    assert.equal(latestRes.status, 200);
    const latestBody = await latestRes.json();
    assert.equal(latestBody.brief.date, '2026-12-15');
    assert.deepEqual(latestBody.availableDates, ['2026-12-15', '2026-12-14']);
    assert.deepEqual(latestBody.existingPhrases, ['与野党']);
    assert.ok(Array.isArray(latestBody.brief.items[0].nhkQuote.ruby));

    const exactRes = await fetch(`${ownerSrv.baseUrl}/api/briefs/2026-12-14`);
    assert.equal(exactRes.status, 200);
    assert.equal((await exactRes.json()).brief.title, '测试时政综述 2026-12-14');

    const badDateRes = await fetch(`${ownerSrv.baseUrl}/api/briefs/not-a-date`);
    assert.equal(badDateRes.status, 400);
    assert.equal((await badDateRes.json()).code, 'INVALID_BRIEF_DATE');

    const missingRes = await fetch(`${ownerSrv.baseUrl}/api/briefs/2026-12-01`);
    assert.equal(missingRes.status, 404);
    assert.equal((await missingRes.json()).code, 'BRIEF_NOT_FOUND');

    const sandboxRes = await fetch(`${sandboxSrv.baseUrl}/api/briefs/latest`);
    assert.equal(sandboxRes.status, 404);
    assert.equal((await sandboxRes.json()).code, 'DAILY_BRIEF_DISABLED');
  } finally {
    await ownerSrv.close();
    await sandboxSrv.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('GET /api/briefs/latest skips a damaged newest file and retries readings after a converter failure', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'three-lans-brief-api-damaged-'));
  await writeBriefAtomic(dir, sampleBrief('2026-12-14'));
  await fs.writeFile(path.join(dir, '2026-12-15.json'), '{bad json', 'utf8');
  let calls = 0;
  const srv = await startServer({ mode: 'owner' }, dir, {
    annotateRuby: async () => {
      calls += 1;
      if (calls === 1) throw new Error('converter not ready');
      return '<ruby>与野党<rt>よやとう</rt></ruby>の<ruby>協議<rt>きょうぎ</rt></ruby>が<ruby>続<rt>つづ</rt></ruby>いています。';
    },
  });
  try {
    const first = await (await fetch(`${srv.baseUrl}/api/briefs/latest`)).json();
    assert.equal(first.brief.date, '2026-12-14');
    assert.deepEqual(first.availableDates, ['2026-12-14']);
    assert.equal(first.brief.items[0].nhkQuote.ruby, undefined);

    // The failure is not remembered: the next request converts again and gets readings.
    const second = await (await fetch(`${srv.baseUrl}/api/briefs/latest`)).json();
    assert.ok(Array.isArray(second.brief.items[0].nhkQuote.ruby));
    const third = await (await fetch(`${srv.baseUrl}/api/briefs/2026-12-14`)).json();
    assert.ok(Array.isArray(third.brief.items[0].nhkQuote.ruby));
    assert.equal(calls, 2, 'a successful conversion is reused for the same sentence');
  } finally {
    await srv.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
