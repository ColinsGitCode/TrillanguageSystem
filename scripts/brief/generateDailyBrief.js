#!/usr/bin/env node
'use strict';

/**
 * Daily NHK Politics + BBC News Japan brief generator.
 *
 * Fetches official NHK ONE Politics RSS and BBC Asia/World/Japan feeds,
 * synthesizes a neutral trilingual (ZH / JA / EN) daily-brief/v1 JSON using
 * DeepSeek, grounds every URL strictly against fetched items, writes atomically
 * to <DAILY_BRIEF_ROOT>/<YYYY-MM-DD>.json, and optionally prewarms Selection TTS.
 */

const path = require('node:path');
const dotenv = require('dotenv');
const {
  isValidBriefDate,
  readBrief,
  resolveBriefRoot,
  validateBrief,
  writeBriefAtomic,
} = require('../../services/dailyBrief/dailyBriefService');

const UA = 'Mozilla/5.0 (compatible; ThreeLANS-DailyBrief/1.0)';
const NHK_POLITICS_RSS = 'https://news.web.nhk/n-data/conf/na/rss/cat4.xml';
const BBC_ASIA_RSS = 'https://feeds.bbci.co.uk/news/world/asia/rss.xml';
const BBC_WORLD_RSS = 'https://feeds.bbci.co.uk/news/world/rss.xml';
const BBC_JAPAN_TOPIC = 'https://www.bbc.com/news/topics/cjnwl8q4g7nt';

function parseArgs(argv) {
  const opts = { force: false, dryRun: false, date: '', envFile: '', outRoot: '', prewarmUrl: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--force') opts.force = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--date' && argv[i + 1]) { opts.date = argv[++i]; }
    else if (arg === '--env-file' && argv[i + 1]) { opts.envFile = argv[++i]; }
    else if (arg === '--out-root' && argv[i + 1]) { opts.outRoot = argv[++i]; }
    else if (arg === '--prewarm-url' && argv[i + 1]) { opts.prewarmUrl = argv[++i]; }
  }
  return opts;
}

function todayJst() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function decodeXml(value) {
  return String(value || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTag(block, tag) {
  const match = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i').exec(block);
  return match ? decodeXml(match[1]) : '';
}

function parseRssXml(xml, limit = 18) {
  const items = [];
  const pattern = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let match;
  while ((match = pattern.exec(xml)) !== null && items.length < limit) {
    const block = match[1];
    let link = extractTag(block, 'link');
    if (link.includes('?at_medium=RSS')) link = link.split('?at_medium=RSS')[0];
    const title = extractTag(block, 'title');
    if (!title || !link) continue;
    items.push({
      title,
      pubDate: extractTag(block, 'pubDate'),
      link,
      description: extractTag(block, 'description'),
    });
  }
  return items;
}

async function fetchText(url, timeoutMs = 15000) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return res.text();
}

function extractBbcJapanArticles(html, limit = 8) {
  const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!m) return [];
  let data;
  try {
    data = JSON.parse(m[1]);
  } catch {
    return [];
  }
  const results = [];
  const seen = new Set();
  const walk = (node) => {
    if (!node || typeof node !== 'object' || results.length >= limit) return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const href = node.href || node.url || '';
    const title = node.title || '';
    if (typeof href === 'string' && href.includes('/news/articles/') && typeof title === 'string' && title.length >= 12) {
      const fullUrl = href.startsWith('http') ? href : `https://www.bbc.com${href}`;
      if (!seen.has(fullUrl)) {
        seen.add(fullUrl);
        const rawTs = node.lastUpdated || node.firstPublished || node.metadata?.lastUpdated || '';
        const pubDate = typeof rawTs === 'number' && rawTs > 1e12
          ? `${new Date(rawTs).toISOString().slice(0, 16).replace('T', ' ')} UTC`
          : String(rawTs || '');
        const desc = typeof node.description === 'string'
          ? node.description
          : typeof node.summary === 'string' ? node.summary : '';
        results.push({ title: title.trim(), pubDate, link: fullUrl, description: desc.trim() });
      }
    }
    Object.values(node).forEach(walk);
  };
  walk(data);
  return results;
}

async function collectFeeds() {
  const [nhkXml, bbcAsiaXml, bbcWorldXml, bbcJapanHtml] = await Promise.all([
    fetchText(NHK_POLITICS_RSS),
    fetchText(BBC_ASIA_RSS).catch(() => ''),
    fetchText(BBC_WORLD_RSS).catch(() => ''),
    fetchText(BBC_JAPAN_TOPIC).catch(() => ''),
  ]);
  const nhkPolitics = parseRssXml(nhkXml, 18);
  const bbcAsia = bbcAsiaXml ? parseRssXml(bbcAsiaXml, 15) : [];
  const bbcWorld = bbcWorldXml ? parseRssXml(bbcWorldXml, 15) : [];
  const bbcJapan = bbcJapanHtml ? extractBbcJapanArticles(bbcJapanHtml, 8) : [];
  if (!nhkPolitics.length) throw new Error('No NHK Politics items fetched');
  return { nhkPolitics, bbcAsia, bbcWorld, bbcJapan };
}

function buildAllowedUrlSet(feeds) {
  const allowed = new Set();
  for (const list of [feeds.nhkPolitics, feeds.bbcAsia, feeds.bbcWorld, feeds.bbcJapan]) {
    for (const item of list) {
      if (item.link) allowed.add(item.link.trim());
    }
  }
  return allowed;
}

// Comparison form for matching a quoted sentence against feed text.
function compact(text) {
  return String(text || '').normalize('NFKC').replace(/[\s「」『』（）()、。，,.!！?？・]/gu, '');
}

// The feed item a story quotes from: its nhkQuote is taken from an NHK item's description,
// so the item whose title or description contains the quote is the story's source.
function findQuotedNhkItem(item, nhkItems) {
  const quote = compact(item?.nhkQuote?.ja);
  if (quote.length < 6) return null;
  return nhkItems.find((entry) => {
    const text = compact(`${entry.title}${entry.description}`);
    return text.includes(quote) || (quote.length >= 12 && text.includes(quote.slice(0, 12)));
  }) || null;
}

// Keeps only URLs that came from the fetched feeds. A story whose links were all invented
// gets the NHK item it quotes; a story that cannot be traced to any feed item is dropped
// rather than shown under someone else's link.
function stripInvalidUrls(brief, allowedUrls, nhkItems = []) {
  const cleanItems = [];
  const dropped = [];
  for (const item of brief.items || []) {
    const validSources = (item.sources || []).filter((s) => allowedUrls.has(String(s?.url || '').trim()));
    if (validSources.length) {
      cleanItems.push({ ...item, sources: validSources });
      continue;
    }
    const quoted = findQuotedNhkItem(item, nhkItems);
    if (quoted) {
      cleanItems.push({ ...item, sources: [{ outlet: 'NHK', label: 'NHK 政治新闻', url: quoted.link }] });
    } else {
      dropped.push(String(item?.id || '?'));
    }
  }
  const cleanBbcDigest = (brief.bbcDigest || []).filter((entry) => allowedUrls.has(String(entry?.url || '').trim()));
  return { brief: { ...brief, items: cleanItems, bbcDigest: cleanBbcDigest }, dropped };
}

// Selection TTS refuses longer text (SELECTION_TTS_MAX_CHARS, default 300); the page plays
// quotes and English headlines through it.
const VOICED_MAX_CHARS = 300;

// The project's DeepSeek client: model-name resolution, the thinking setting, timeouts and
// structured errors. Loaded after dotenv, and given the settings explicitly, because
// lib/serverConfig reads its defaults when first required.
function defaultGenerateJson(prompt) {
  const { generateJson } = require('../../services/llm/deepseekService');
  return generateJson(prompt, {
    model: process.env.DEEPSEEK_MODEL || undefined,
    thinking: process.env.DEEPSEEK_THINKING || undefined,
    temperature: 0.2,
    timeoutMs: 180000,
  });
}

async function synthesizeBriefWithDeepSeek(date, feeds, { generateJson = defaultGenerateJson } = {}) {
  if (!String(process.env.DEEPSEEK_API_KEY || '').trim()) throw new Error('DEEPSEEK_API_KEY is required');

  const systemPrompt = [
    'You are an objective, strictly neutral Japanese & international politics news editor for a trilingual (ZH/JA/EN) learner.',
    'Produce ONLY valid JSON matching the exact schema daily-brief/v1.',
    'Rules:',
    '1. Ground EVERY fact, quote, and URL strictly in the provided NHK and BBC feed items. NEVER invent URLs or facts.',
    '2. Attribute all statements and positions neutrally to NHK, BBC, political parties, ministries, or officials. Never take partisan sides.',
    '3. Select the 4 to 5 most substantive Japanese politics / diplomacy / policy stories from nhkPolitics (skip routine PM schedule logs unless major).',
    '4. When BBC feeds cover a related topic (e.g., G20, regional diplomacy, Japan society/economy), incorporate the BBC angle in `bbcAngle` and add that BBC URL to `sources`. When BBC has no separate piece for a domestic Diet/ministry item, omit `bbcAngle` and provide a clear journalistic `summaryEn` attributed to NHK.',
    '5. In `bbcDigest`, include 1 to 3 relevant latest BBC items from `bbcJapan` / `bbcAsia` / `bbcWorld` (Japan or closely linked regional diplomacy).',
    '6. In `nhkQuote`, quote ONE crisp Japanese sentence verbatim from the NHK item description (at most 120 characters; it is read aloud), provide full hiragana `reading` and faithful Chinese `zh`. Omit `ruby`.',
    '7. Provide 6 to 8 high-frequency Japanese political vocabulary items in `vocabulary` with hiragana `reading`, idiomatic news English `en`, concise Chinese `zh`, and today-specific `context`.',
    '8. Provide 2 concise `watchNext` items (`zh` and `en`).',
    '9. Keep every `headlineEn` under 160 characters; it is read aloud.',
  ].join('\n');

  const userPayload = {
    targetDate: date,
    timeZone: 'Asia/Tokyo',
    requiredSchema: {
      format: 'daily-brief/v1',
      date,
      timeZone: 'Asia/Tokyo',
      generatedAtUtc: new Date().toISOString(),
      title: '简洁中文标题（<=40字）',
      overview: { zh: '2-3句中文今日政坛主线', en: '2-3 sentence English overview' },
      items: [
        {
          id: '01',
          category: '安保 / 内政 / 外交 / 民生 / 经济',
          headlineZh: '中文小标题',
          headlineEn: 'English headline',
          summaryZh: '中文要点与各方立场（归因NHK/BBC）',
          summaryEn: 'Concise journalistic English summary attributed to NHK/BBC',
          bbcAngle: 'Optional: BBC framing/quote when BBC covers this story',
          nhkQuote: { ja: 'NHK 日语核心句', reading: '全平假名读音', zh: '中文译文' },
          sources: [{ outlet: 'NHK or BBC', label: 'NHK 政治新闻 / BBC News', url: 'verbatim URL from feeds' }],
        },
      ],
      bbcDigest: [{ title: 'verbatim BBC title', publishedAt: 'pubDate', summaryZh: '中文简述', summaryEn: 'English summary', url: 'verbatim BBC URL' }],
      vocabulary: [{ ja: '日语词', reading: '平假名读音', en: 'English news expression', zh: '中文含义', context: '今日新闻语境' }],
      watchNext: [{ zh: '中文关注点', en: 'English watch-next note' }],
    },
    feeds,
  };

  const prompt = `${systemPrompt}\n\nInput (JSON):\n${JSON.stringify(userPayload)}`;
  const result = await generateJson(prompt);
  let parsed;
  try {
    parsed = JSON.parse(result.text);
  } catch {
    throw new Error('DeepSeek returned text that is not JSON');
  }
  parsed.format = 'daily-brief/v1';
  parsed.date = date;
  parsed.timeZone = 'Asia/Tokyo';
  parsed.generatedAtUtc = new Date().toISOString();
  // Remove ruby if model emitted it to avoid malformed Han/kana boundary issues.
  if (Array.isArray(parsed.items)) {
    parsed.items.forEach((item) => {
      if (item?.nhkQuote && 'ruby' in item.nhkQuote) delete item.nhkQuote.ruby;
    });
  }
  const allowedUrls = buildAllowedUrlSet(feeds);
  const { brief: grounded, dropped } = stripInvalidUrls(parsed, allowedUrls, feeds.nhkPolitics);
  if (dropped.length) console.warn(`Dropped ${dropped.length} story item(s) without a traceable feed source: ${dropped.join(', ')}`);
  const validated = validateBrief(grounded);
  const tooLong = validated.items.filter((item) => (
    Array.from(item.nhkQuote.ja).length > VOICED_MAX_CHARS || Array.from(item.headlineEn).length > VOICED_MAX_CHARS
  ));
  if (tooLong.length) console.warn(`${tooLong.length} story item(s) are too long to read aloud; the page skips them.`);
  return validated;
}

async function prewarmSelectionTts(prewarmUrl, brief) {
  if (!prewarmUrl) return;
  const items = [];
  const voiced = (text) => Boolean(text) && Array.from(text).length <= VOICED_MAX_CHARS;
  for (const story of brief.items.slice(0, 5)) {
    if (voiced(story.nhkQuote?.ja)) {
      items.push({ text: story.nhkQuote.ja, language: 'ja', speed: 1 });
      items.push({ text: story.nhkQuote.ja, language: 'ja', speed: 0.8 });
    }
    if (voiced(story.headlineEn)) {
      items.push({ text: story.headlineEn, language: 'en', speed: 1 });
    }
  }
  try {
    const capped = items.slice(0, 12);
    for (let i = 0; i < capped.length; i += 4) {
      const batch = capped.slice(i, i + 4);
      const res = await fetch(prewarmUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: batch }),
        signal: AbortSignal.timeout(10000),
      });
      console.log('Prewarm selection TTS status:', res.status, 'batch:', batch.length);
    }
  } catch (error) {
    console.warn('Prewarm skipped:', error.message);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.envFile) dotenv.config({ path: path.resolve(opts.envFile) });
  else dotenv.config();

  const date = opts.date || todayJst();
  if (!isValidBriefDate(date)) throw new Error(`Invalid date: ${date}`);
  const root = opts.outRoot || resolveBriefRoot(process.env);
  if (!root && !opts.dryRun) throw new Error('DAILY_BRIEF_ROOT or TEXTBOOK_SOURCE_ROOT must be set');

  if (!opts.force && !opts.dryRun) {
    const existing = await readBrief(root, date).catch(() => null);
    if (existing) {
      console.log(JSON.stringify({ status: 'skipped_existing', date, title: existing.title }));
      return;
    }
  }

  const feeds = await collectFeeds();
  const brief = await synthesizeBriefWithDeepSeek(date, feeds);
  if (opts.dryRun) {
    console.log(JSON.stringify(brief, null, 2));
    return;
  }
  const written = await writeBriefAtomic(root, brief);
  await prewarmSelectionTts(opts.prewarmUrl || process.env.DAILY_BRIEF_PREWARM_URL || '', brief);
  console.log(JSON.stringify({
    status: 'published',
    date: written.date,
    bytes: written.bytes,
    items: brief.items.length,
    vocab: brief.vocabulary.length,
    bbcDigest: brief.bbcDigest.length,
    title: brief.title,
  }));
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.stack || err.message);
    process.exitCode = 1;
  });
}

module.exports = { parseRssXml, extractBbcJapanArticles, findQuotedNhkItem, stripInvalidUrls, synthesizeBriefWithDeepSeek, todayJst };
