'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { parseFlag } = require('../../lib/envFlag');
const { DAILY_BRIEF_ENABLED_DEFAULT } = require('../../lib/serverConfig');

const DAILY_BRIEF_SUBDIR = 'daily-briefs';
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_BRIEF_BYTES = 256 * 1024;
const IS_HAN = /^[\p{Script=Han}々]+$/u;
const IS_HIRA = /^[ぁ-ゖー]+$/u;

function createError(message, status, code) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

function briefEnabled(policy, env = process.env) {
  return policy?.mode === 'owner' && parseFlag(env.DAILY_BRIEF_ENABLED, DAILY_BRIEF_ENABLED_DEFAULT);
}

function resolveBriefRoot(env = process.env) {
  const explicit = String(env.DAILY_BRIEF_ROOT || '').trim();
  if (explicit) return explicit;
  const sourceRoot = String(env.TEXTBOOK_SOURCE_ROOT || '').trim();
  return sourceRoot ? path.join(sourceRoot, DAILY_BRIEF_SUBDIR) : '';
}

function isValidBriefDate(value) {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function textOK(value, maxLen) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLen;
}

function sanitizeHttpsUrl(value) {
  if (!textOK(value, 2048)) return null;
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function validateRuby(ruby, expectedJa) {
  if (ruby === undefined) return;
  if (!Array.isArray(ruby) || ruby.length === 0 || ruby.length > 500) {
    throw createError('Invalid brief ruby segments', 400, 'INVALID_BRIEF');
  }
  for (const part of ruby) {
    if (typeof part === 'string') {
      if (!part.length || /[\p{Script=Han}々]/u.test(part)) {
        throw createError('Invalid brief ruby text segment', 400, 'INVALID_BRIEF');
      }
    } else if (
      !part
      || typeof part.base !== 'string'
      || !IS_HAN.test(part.base)
      || !textOK(part.reading, 120)
      || !IS_HIRA.test(part.reading)
    ) {
      throw createError('Invalid brief ruby kanji segment', 400, 'INVALID_BRIEF');
    }
  }
  const reconstructed = ruby.map((part) => (typeof part === 'string' ? part : part.base)).join('');
  if (reconstructed !== expectedJa) {
    throw createError('Brief ruby segments do not match quote text', 400, 'INVALID_BRIEF');
  }
}

function validateSources(sources) {
  if (!Array.isArray(sources) || sources.length === 0 || sources.length > 8) {
    throw createError('Invalid brief sources', 400, 'INVALID_BRIEF');
  }
  return sources.map((entry) => {
    const url = sanitizeHttpsUrl(entry?.url);
    if (!url || !textOK(entry?.outlet, 40) || !textOK(entry?.label, 120)) {
      throw createError('Invalid brief source entry', 400, 'INVALID_BRIEF');
    }
    return {
      outlet: entry.outlet.trim(),
      label: entry.label.trim(),
      url,
    };
  });
}

function validateBrief(data) {
  if (!data || typeof data !== 'object') {
    throw createError('Invalid daily brief payload', 400, 'INVALID_BRIEF');
  }
  if (data.format !== 'daily-brief/v1' || !isValidBriefDate(data.date)) {
    throw createError('Invalid daily brief format or date', 400, 'INVALID_BRIEF');
  }
  if (!textOK(data.timeZone, 64) || !textOK(data.generatedAtUtc, 64) || !textOK(data.title, 200)) {
    throw createError('Invalid daily brief metadata', 400, 'INVALID_BRIEF');
  }
  if (!data.overview || !textOK(data.overview.zh, 1200) || !textOK(data.overview.en, 1500)) {
    throw createError('Invalid daily brief overview', 400, 'INVALID_BRIEF');
  }
  if (!Array.isArray(data.items) || data.items.length === 0 || data.items.length > 12) {
    throw createError('Invalid daily brief items', 400, 'INVALID_BRIEF');
  }

  const seenIds = new Set();
  const items = data.items.map((item) => {
    if (
      !item
      || !textOK(item.id, 32)
      || seenIds.has(item.id)
      || !textOK(item.category, 60)
      || !textOK(item.headlineZh, 240)
      || !textOK(item.headlineEn, 320)
      || !textOK(item.summaryZh, 2000)
      || !textOK(item.summaryEn, 2400)
    ) {
      throw createError('Invalid daily brief story item', 400, 'INVALID_BRIEF');
    }
    seenIds.add(item.id);
    // The angle is optional: missing, null and blank all mean "no BBC angle".
    const bbcAngle = item.bbcAngle == null ? '' : item.bbcAngle;
    if (typeof bbcAngle !== 'string' || (bbcAngle.trim() && !textOK(bbcAngle, 1500))) {
      throw createError('Invalid brief BBC angle', 400, 'INVALID_BRIEF');
    }
    const quote = item.nhkQuote;
    if (!quote || !textOK(quote.ja, 800) || !textOK(quote.reading, 1200) || !textOK(quote.zh, 800)) {
      throw createError('Invalid brief NHK quote', 400, 'INVALID_BRIEF');
    }
    validateRuby(quote.ruby, quote.ja);
    return {
      id: item.id.trim(),
      category: item.category.trim(),
      headlineZh: item.headlineZh.trim(),
      headlineEn: item.headlineEn.trim(),
      summaryZh: item.summaryZh.trim(),
      summaryEn: item.summaryEn.trim(),
      ...(bbcAngle.trim() ? { bbcAngle: bbcAngle.trim() } : {}),
      nhkQuote: {
        ja: quote.ja.trim(),
        reading: quote.reading.trim(),
        zh: quote.zh.trim(),
        ...(quote.ruby ? { ruby: quote.ruby } : {}),
      },
      sources: validateSources(item.sources),
    };
  });

  const bbcDigest = Array.isArray(data.bbcDigest) ? data.bbcDigest.slice(0, 8).map((entry) => {
    const url = sanitizeHttpsUrl(entry?.url);
    if (!url || !textOK(entry?.title, 260) || !textOK(entry?.summaryZh, 1000) || !textOK(entry?.summaryEn, 1200)) {
      throw createError('Invalid BBC digest entry', 400, 'INVALID_BRIEF');
    }
    return {
      title: entry.title.trim(),
      publishedAt: textOK(entry.publishedAt, 64) ? entry.publishedAt.trim() : '',
      summaryZh: entry.summaryZh.trim(),
      summaryEn: entry.summaryEn.trim(),
      url,
    };
  }) : [];

  const vocabulary = Array.isArray(data.vocabulary) ? data.vocabulary.slice(0, 30).map((entry) => {
    if (
      !entry
      || !textOK(entry.ja, 120)
      || !textOK(entry.reading, 200)
      || !textOK(entry.en, 240)
      || !textOK(entry.zh, 200)
      || !textOK(entry.context, 400)
    ) {
      throw createError('Invalid vocabulary entry', 400, 'INVALID_BRIEF');
    }
    return {
      ja: entry.ja.trim(),
      reading: entry.reading.trim(),
      en: entry.en.trim(),
      zh: entry.zh.trim(),
      context: entry.context.trim(),
    };
  }) : [];

  const watchNext = Array.isArray(data.watchNext) ? data.watchNext.slice(0, 6).map((entry) => {
    if (!entry || !textOK(entry.zh, 500) || !textOK(entry.en, 600)) {
      throw createError('Invalid watchNext entry', 400, 'INVALID_BRIEF');
    }
    return { zh: entry.zh.trim(), en: entry.en.trim() };
  }) : [];

  return {
    format: 'daily-brief/v1',
    date: data.date,
    timeZone: data.timeZone.trim(),
    generatedAtUtc: data.generatedAtUtc.trim(),
    title: data.title.trim(),
    overview: {
      zh: data.overview.zh.trim(),
      en: data.overview.en.trim(),
    },
    items,
    bbcDigest,
    vocabulary,
    watchNext,
  };
}

async function resolveSafeBase(root) {
  if (!root) return null;
  try {
    const base = await fs.realpath(root);
    const stat = await fs.stat(base);
    return stat.isDirectory() ? base : null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function readBriefFromBase(base, date) {
  if (!isValidBriefDate(date)) {
    throw createError('日期格式无效，应为 YYYY-MM-DD', 400, 'INVALID_BRIEF_DATE');
  }
  const filePath = path.join(base, `${date}.json`);
  let realFile;
  try {
    realFile = await fs.realpath(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  if (realFile !== filePath) return null;
  const stat = await fs.stat(realFile);
  if (!stat.isFile() || stat.size > MAX_BRIEF_BYTES) return null;
  const raw = await fs.readFile(realFile, 'utf8');
  const validated = validateBrief(JSON.parse(raw));
  if (validated.date !== date) return null;
  return validated;
}

async function readBrief(root, date) {
  if (!isValidBriefDate(date)) {
    throw createError('日期格式无效，应为 YYYY-MM-DD', 400, 'INVALID_BRIEF_DATE');
  }
  const base = await resolveSafeBase(root);
  if (!base) return null;
  return readBriefFromBase(base, date);
}

// Damaged files are skipped before counting, so `limit` valid briefs come back even when
// the newest files are broken. Reading stops after a bounded number of files.
const MAX_SCANNED_BRIEFS = 180;

async function listBriefs(root, { limit = 60 } = {}) {
  const base = await resolveSafeBase(root);
  if (!base) return [];
  const wanted = Math.max(1, Math.min(MAX_SCANNED_BRIEFS, Number(limit) || 60));
  const entries = await fs.readdir(base);
  const dates = entries
    .filter((name) => name.endsWith('.json') && isValidBriefDate(name.slice(0, -5)))
    .map((name) => name.slice(0, -5))
    .sort((a, b) => b.localeCompare(a))
    .slice(0, MAX_SCANNED_BRIEFS);

  const summaries = [];
  for (const date of dates) {
    // One damaged file must never hide other valid daily briefs.
    const brief = await readBriefFromBase(base, date).catch(() => null);
    if (!brief) continue;
    summaries.push({
      date: brief.date,
      title: brief.title,
      overviewZh: brief.overview.zh,
      overviewEn: brief.overview.en,
      itemCount: brief.items.length,
      vocabCount: brief.vocabulary.length,
      generatedAtUtc: brief.generatedAtUtc,
    });
    if (summaries.length >= wanted) break;
  }
  return summaries;
}

function parseRubyHtmlToSegments(html, expectedJa) {
  if (typeof html !== 'string' || typeof expectedJa !== 'string' || !expectedJa) return undefined;
  const parts = [];
  const pattern = /<ruby>([^<]+)<rt>([^<]+)<\/rt><\/ruby>/gi;
  let lastIndex = 0;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    if (match.index > lastIndex) {
      const plain = html.slice(lastIndex, match.index);
      if (/[\p{Script=Han}々]/u.test(plain)) return undefined;
      if (plain.length) parts.push(plain);
    }
    const base = match[1];
    const reading = match[2];
    if (!IS_HAN.test(base) || !IS_HIRA.test(reading)) return undefined;
    parts.push({ base, reading });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < html.length) {
    const tail = html.slice(lastIndex);
    if (/[\p{Script=Han}々]/u.test(tail)) return undefined;
    if (tail.length) parts.push(tail);
  }
  if (!parts.length) return undefined;
  const reconstructed = parts.map((p) => (typeof p === 'string' ? p : p.base)).join('');
  return reconstructed === expectedJa ? parts : undefined;
}

async function enrichBriefRuby(brief, toRubyFn) {
  if (!brief || typeof toRubyFn !== 'function') return brief;
  const items = await Promise.all(brief.items.map(async (item) => {
    if (item.nhkQuote.ruby) return item;
    try {
      const html = await toRubyFn(item.nhkQuote.ja);
      const ruby = parseRubyHtmlToSegments(html, item.nhkQuote.ja);
      if (!ruby) return item;
      return { ...item, nhkQuote: { ...item.nhkQuote, ruby } };
    } catch {
      return item;
    }
  }));
  return { ...brief, items };
}

function briefSearchFields(brief) {
  const fields = [brief.title, brief.overview.zh, brief.overview.en];
  for (const item of brief.items) {
    fields.push(item.category, item.headlineZh, item.headlineEn, item.summaryZh, item.summaryEn, item.nhkQuote.ja, item.nhkQuote.zh);
    if (item.bbcAngle) fields.push(item.bbcAngle);
  }
  for (const bbc of brief.bbcDigest) {
    fields.push(bbc.title, bbc.summaryZh, bbc.summaryEn);
  }
  for (const v of brief.vocabulary) {
    fields.push(v.ja, v.reading, v.en, v.zh, v.context);
  }
  return fields;
}

async function searchBriefs(root, rawQuery, { limit = 30 } = {}) {
  const query = String(rawQuery || '').trim();
  if (!query) return listBriefs(root, { limit });
  const needle = query.toLowerCase();
  const base = await resolveSafeBase(root);
  if (!base) return [];
  const entries = await fs.readdir(base);
  const dates = entries
    .filter((name) => name.endsWith('.json') && isValidBriefDate(name.slice(0, -5)))
    .map((name) => name.slice(0, -5))
    .sort((a, b) => b.localeCompare(a))
    .slice(0, MAX_SCANNED_BRIEFS);

  const maxResults = Math.max(1, Math.min(60, Number(limit) || 30));
  const matches = [];
  for (const date of dates) {
    const brief = await readBriefFromBase(base, date).catch(() => null);
    if (!brief) continue;
    const fields = briefSearchFields(brief);
    let hitField = '';
    let matchCount = 0;
    for (const field of fields) {
      if (field && field.toLowerCase().includes(needle)) {
        matchCount += 1;
        if (!hitField) hitField = field;
      }
    }
    if (!matchCount) continue;
    matches.push({
      date: brief.date,
      title: brief.title,
      overviewZh: brief.overview.zh,
      overviewEn: brief.overview.en,
      itemCount: brief.items.length,
      vocabCount: brief.vocabulary.length,
      generatedAtUtc: brief.generatedAtUtc,
      matchCount,
      matchSnippet: hitField.length > 140 ? `${hitField.slice(0, 140)}…` : hitField,
    });
    if (matches.length >= maxResults) break;
  }
  return matches;
}

async function readLatestBrief(root) {
  const summaries = await listBriefs(root, { limit: 1 });
  if (!summaries.length) return null;
  return readBrief(root, summaries[0].date);
}

async function writeBriefAtomic(root, brief) {
  const validated = validateBrief(brief);
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const base = await fs.realpath(root);
  const target = path.join(base, `${validated.date}.json`);
  const temp = path.join(base, `.${validated.date}.${randomUUID()}.tmp`);
  const serialized = `${JSON.stringify(validated, null, 2)}\n`;
  if (Buffer.byteLength(serialized, 'utf8') > MAX_BRIEF_BYTES) {
    throw createError('Brief exceeds maximum allowed size', 400, 'BRIEF_TOO_LARGE');
  }
  try {
    await fs.writeFile(temp, serialized, { flag: 'wx', mode: 0o600 });
    await fs.rename(temp, target);
  } finally {
    await fs.rm(temp, { force: true }).catch(() => {});
  }
  return { date: validated.date, path: target, bytes: Buffer.byteLength(serialized, 'utf8') };
}

module.exports = {
  DAILY_BRIEF_SUBDIR,
  DATE_PATTERN,
  MAX_BRIEF_BYTES,
  briefEnabled,
  resolveBriefRoot,
  isValidBriefDate,
  sanitizeHttpsUrl,
  validateBrief,
  listBriefs,
  searchBriefs,
  readBrief,
  readLatestBrief,
  writeBriefAtomic,
  parseRubyHtmlToSegments,
  enrichBriefRuby,
};
