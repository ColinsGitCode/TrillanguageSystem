'use strict';

const crypto = require('node:crypto');
const { analyzeJapaneseTokens } = require('../japaneseText/japaneseFurigana');
const { createDictionaryReader } = require('./pronunciationPorts');
const {
  JAPANESE_RE,
  toHiragana,
  stripMarkdownToJapaneseText,
  isUnresolvedHanResidue,
  codePointLength,
  findAll,
  overlaps,
  parseLegacyRubyTokens,
  shiftToken,
  mapLegacyTokensToPlainText,
} = require('./japaneseSegments');

const ANALYZER_VERSION = 'kuromoji-kuroshiro-v1';
const PROJECTION_VERSION = 'pronunciation-plain-text-v1';

function sha256(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

function sourceHash(value) {
  return sha256(value);
}

function chooseDictionaryTokens(text, entries, dictionaryVersion) {
  const selected = [];
  for (const entry of [...entries].sort((a, b) => String(b.surface).length - String(a.surface).length)) {
    for (const span of findAll(text, entry.surface)) {
      if (selected.some((existing) => overlaps(existing, span))) continue;
      selected.push({
        ...span,
        surface: entry.surface,
        readingRaw: entry.reading,
        readingHiragana: toHiragana(entry.reading),
        unitKind: entry.unitKind || 'word',
        status: 'accepted',
        source: 'dictionary',
        ruleVersion: dictionaryVersion,
        evidence: {
          reason: entry.reason || 'dictionary',
          ...(entry.foreignOrigin ? { foreignOrigin: entry.foreignOrigin } : {}),
        },
        components: [],
      });
    }
  }
  return selected;
}

// A する-verb built on a noun ("更新する") is analysed as two tokens: the noun
// tagged サ変接続 and a separate する inflection. Reporting the noun's dictionary
// form as "更新" told the reader nothing, and the compound only showed up on a
// bare "し". These helpers report the compound once, on the noun.
//
// The サ変接続 tag alone is not sufficient: "表示を" carries it while being used
// as a plain noun, so the following token must really be する.
function isSuruInflection(analyzed) {
  return Boolean(analyzed)
    && analyzed.pos === '動詞'
    && analyzed.basic_form === 'する';
}

function suruCompoundBasicForm(analyzerTokens, index, surface) {
  const analyzed = analyzerTokens[index];
  if (!analyzed || analyzed.pos !== '名詞' || analyzed.pos_detail_1 !== 'サ変接続') return null;
  if (!isSuruInflection(analyzerTokens[index + 1])) return null;
  return `${surface}する`;
}

// The する fragment itself is now redundant: suppressing its dictionary form
// keeps the compound reported once instead of on both halves.
function isMergedSuruInflection(analyzerTokens, index) {
  const previous = analyzerTokens[index - 1];
  return isSuruInflection(analyzerTokens[index])
    && Boolean(previous)
    && previous.pos === '名詞'
    && previous.pos_detail_1 === 'サ変接続';
}

function addTokenKeys(tokens) {
  return [...tokens]
    .sort((a, b) => a.startCodePoint - b.startCodePoint || b.endCodePoint - a.endCodePoint)
    .map((token, index) => ({ ...token, tokenKey: `token:${index + 1}` }));
}

async function buildTokens(text, { dictionaryReader = createDictionaryReader(), legacyMarkdown = null, japaneseSegments = null } = {}) {
  const plainText = String(text || '').trim();
  const segments = japaneseSegments?.length
    ? japaneseSegments
    : [{ text: plainText, startCodePoint: 0, endCodePoint: codePointLength(plainText) }];
  const tokens = [];
  const skippedTokens = [];
  for (const segment of segments) {
    tokens.push(...chooseDictionaryTokens(segment.text, dictionaryReader.entries(), dictionaryReader.version())
      .map((token) => shiftToken(token, segment.startCodePoint)));
    const analyzerTokens = await analyzeJapaneseTokens(segment.text);
    let searchCursor = 0;
    for (const [analyzedIndex, analyzed] of analyzerTokens.entries()) {
      const surface = String(analyzed.surface_form || '');
      if (!surface || !JAPANESE_RE.test(surface)) continue;
      const index = segment.text.indexOf(surface, searchCursor);
      if (index < 0) continue;
      const span = {
        startCodePoint: segment.startCodePoint + codePointLength(segment.text.slice(0, index)),
        endCodePoint: segment.startCodePoint + codePointLength(segment.text.slice(0, index + surface.length)),
      };
      searchCursor = index + surface.length;
      if (isUnresolvedHanResidue(analyzed, surface)) {
        skippedTokens.push({
          ...span,
          surface,
          reason: 'han-only-without-reading',
          analyzerVersion: ANALYZER_VERSION,
        });
        continue;
      }
      const overlapping = tokens.find((existing) => overlaps(existing, span));
      if (overlapping) {
        // A dictionary token already owns this span (katakana loanwords such as
        // リフレッシュ). The compound still has to be recorded here, otherwise
        // suppressing the する half would leave リフレッシュする reported nowhere.
        const claimedCompound = suruCompoundBasicForm(analyzerTokens, analyzedIndex, surface);
        if (claimedCompound && !overlapping.evidence?.basicForm) {
          overlapping.evidence = { ...(overlapping.evidence || {}), basicForm: claimedCompound };
        }
        continue;
      }
      const readingRaw = analyzed.reading && analyzed.reading !== '*' ? analyzed.reading : null;
      tokens.push({
        ...span,
        surface,
        readingRaw,
        readingHiragana: readingRaw ? toHiragana(readingRaw) : null,
        unitKind: Array.from(surface).length === 1 ? 'kanji' : 'word',
        status: readingRaw ? 'accepted' : 'unresolved',
        source: 'analyzer',
        ruleVersion: ANALYZER_VERSION,
        evidence: {
          basicForm: suruCompoundBasicForm(analyzerTokens, analyzedIndex, surface)
            || analyzed.basic_form
            || null,
          pos: analyzed.pos || null,
          posDetail: analyzed.pos_detail_1 || null,
          ...(isMergedSuruInflection(analyzerTokens, analyzedIndex)
            ? { suruCompoundOf: analyzerTokens[analyzedIndex - 1].surface_form }
            : {}),
        },
        components: [],
      });
    }
  }
  if (legacyMarkdown && /<ruby[\s>]/iu.test(legacyMarkdown)) {
    const legacy = parseLegacyRubyTokens(legacyMarkdown);
    tokens.push(...mapLegacyTokensToPlainText(legacy.tokens, plainText, segments));
  }
  const accepted = tokens
    .filter((token, index, all) => !all.some((other, otherIndex) => (
      otherIndex < index && other.status === 'accepted' && overlaps(other, token)
    )));
  return {
    plainText,
    tokens: addTokenKeys(accepted),
    skippedTokens,
    status: accepted.some((token) => token.status === 'unresolved') ? 'partial' : 'ready',
  };
}

function documentHash(plainText, tokens) {
  return sha256(JSON.stringify({
    projectionVersion: PROJECTION_VERSION,
    plainText,
    tokens: tokens.map((token) => ({
      tokenKey: token.tokenKey, surface: token.surface, startCodePoint: token.startCodePoint,
      endCodePoint: token.endCodePoint, readingRaw: token.readingRaw, readingHiragana: token.readingHiragana,
      unitKind: token.unitKind, status: token.status, source: token.source, ruleVersion: token.ruleVersion,
    })),
  }));
}

function localizePronunciationProjection(markdown, sourcePlainText, tokens, preferredText = '') {
  const targetPlainText = stripMarkdownToJapaneseText(markdown);
  const source = String(sourcePlainText || '');
  const preferred = stripMarkdownToJapaneseText(preferredText);
  let sourceUtf16Start = source.indexOf(targetPlainText);
  let targetUtf16Start = 0;
  let matchText = targetPlainText;
  if (sourceUtf16Start < 0 && preferred) {
    sourceUtf16Start = source.indexOf(preferred);
    targetUtf16Start = targetPlainText.indexOf(preferred);
    matchText = preferred;
  }
  if (sourceUtf16Start < 0 || targetUtf16Start < 0 || !matchText) {
    return { plainText: targetPlainText, tokens: [] };
  }
  const sourceStart = codePointLength(source.slice(0, sourceUtf16Start));
  const targetStart = codePointLength(targetPlainText.slice(0, targetUtf16Start));
  const sourceEnd = sourceStart + codePointLength(matchText);
  return {
    plainText: targetPlainText,
    tokens: tokens
      .filter((token) => token.startCodePoint >= sourceStart && token.endCodePoint <= sourceEnd)
      .map((token) => ({
        ...token,
        startCodePoint: targetStart + token.startCodePoint - sourceStart,
        endCodePoint: targetStart + token.endCodePoint - sourceStart,
      })),
  };
}

module.exports = {
  ANALYZER_VERSION,
  PROJECTION_VERSION,
  sha256,
  sourceHash,
  buildTokens,
  documentHash,
  localizePronunciationProjection,
};
