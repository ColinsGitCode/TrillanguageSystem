'use strict';

const crypto = require('node:crypto');
const { normalizeSurface } = require('./localGlossaryNormalizer');

const MAX_TEXT_CODEPOINTS = 300;
const MAX_CONTEXT_CODEPOINTS = 400;
const MAX_READING_CODEPOINTS = 80;
const MAX_GLOSS_CODEPOINTS = 120;
const VALID_LANGUAGES = new Set(['en', 'ja']);
const VALID_CONFIDENCE = new Set(['high', 'medium', 'low']);
const VALID_SOURCE_KINDS = new Set(['manual', 'llm-confirmed', 'imported']);
const VALID_FEEDBACK_OUTCOMES = new Set(['shown', 'rejected', 'switched', 'corrected']);
const VALID_FEEDBACK_SOURCE_KINDS = new Set([
  'current-card', 'textbook', 'manual', 'llm-confirmed', 'imported', 'history-card', 'dictionary',
]);
const VALID_FEEDBACK_SOURCE_DETAILS = new Set([
  '本卡片', '教材确认', '本地词库', '人工确认', '本地导入', '历史卡片', '本地词典',
  '精选本地词典', '中文维基词典 · 直接日中', 'JMdict · 英中桥接', 'ECDICT',
]);
const VALID_FEEDBACK_MATCH_REASONS = new Set(['reading', 'context', 'exact-form', 'normalized-form']);
const MAX_FEEDBACK_TERM_CODEPOINTS = 80;
const MAX_FEEDBACK_COUNT = 50;

function sha256(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

function httpError(status, code, message, details) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  if (details) error.details = details;
  return error;
}

function validateLanguage(language) {
  const value = String(language || '').trim();
  if (!VALID_LANGUAGES.has(value)) throw httpError(400, 'LOCAL_GLOSSARY_LANGUAGE_INVALID', 'language must be en or ja');
  return value;
}

function validateText(value, field = 'text', max = MAX_TEXT_CODEPOINTS) {
  const text = normalizeSurface(value);
  const length = Array.from(text).length;
  if (!text || length > max) throw httpError(400, 'LOCAL_GLOSSARY_TEXT_INVALID', `${field} must contain 1-${max} characters`);
  return text;
}

function validateDisplayText(value, field = 'text', max = MAX_GLOSS_CODEPOINTS) {
  const text = String(value || '').normalize('NFKC').replace(/\s+/gu, ' ').trim();
  const length = Array.from(text).length;
  if (!text || length > max) throw httpError(400, 'LOCAL_GLOSSARY_TEXT_INVALID', `${field} must contain 1-${max} characters`);
  return text;
}

function optionalHint(value, max) {
  const text = String(value || '').normalize('NFKC').replace(/\s+/gu, ' ').trim();
  return Array.from(text).slice(0, max).join('');
}

function boundedCount(value) {
  const count = Number(value);
  if (!Number.isFinite(count) || count < 0) return 0;
  return Math.min(Math.floor(count), MAX_FEEDBACK_COUNT);
}

function validateFeedbackSourceKind(value) {
  const sourceKind = String(value || '').trim();
  if (!VALID_FEEDBACK_SOURCE_KINDS.has(sourceKind)) {
    throw httpError(400, 'LOCAL_GLOSSARY_FEEDBACK_SOURCE_INVALID', 'sourceKind is not recognized');
  }
  return sourceKind;
}

function feedbackSourceDetail(value) {
  const sourceDetail = String(value || '').normalize('NFKC').trim();
  return VALID_FEEDBACK_SOURCE_DETAILS.has(sourceDetail) ? sourceDetail : null;
}

function feedbackSenseKey(value) {
  const senseKey = String(value || '').normalize('NFKC').trim() || 'default';
  return /^[\p{L}\p{N}._:-]{1,80}$/u.test(senseKey) ? senseKey : 'default';
}

function feedbackMatchReason(value) {
  const matchReason = String(value || '').trim();
  return VALID_FEEDBACK_MATCH_REASONS.has(matchReason) ? matchReason : null;
}

function normalizeReading(value) {
  return optionalHint(value, MAX_READING_CODEPOINTS).replace(/[ァ-ヶ]/gu, (character) => (
    String.fromCodePoint(character.codePointAt(0) - 0x60)
  ));
}

function plainText(value) {
  return String(value || '')
    .replace(/<rt[\s\S]*?<\/rt>/giu, '')
    .replace(/<rp[\s\S]*?<\/rp>/giu, '')
    .replace(/<[^>]+>/gu, '')
    .replace(/\*\*|__|`/gu, '')
    .normalize('NFKC')
    .replace(/\s+/gu, ' ')
    .trim();
}

module.exports = {
  MAX_TEXT_CODEPOINTS,
  MAX_CONTEXT_CODEPOINTS,
  MAX_READING_CODEPOINTS,
  MAX_GLOSS_CODEPOINTS,
  MAX_FEEDBACK_TERM_CODEPOINTS,
  VALID_CONFIDENCE,
  VALID_SOURCE_KINDS,
  VALID_FEEDBACK_OUTCOMES,
  sha256,
  httpError,
  validateLanguage,
  validateText,
  validateDisplayText,
  optionalHint,
  boundedCount,
  validateFeedbackSourceKind,
  feedbackSourceDetail,
  feedbackSenseKey,
  feedbackMatchReason,
  normalizeReading,
  plainText,
};
