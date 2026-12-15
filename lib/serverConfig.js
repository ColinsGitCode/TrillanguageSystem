'use strict';

// Process-wide configuration and small pure helpers shared across server.js,
// the route modules, and the generation service. Kept dependency-free (only
// node builtins) so anything can require it without pulling in services.

const { envFlag } = require('./envFlag');

// Feature switches default to the owner deployment's real state, so the code,
// .env.example and docker-compose.yml describe one configuration. Compose
// passes an empty value unless .env overrides it; empty means this default.
// Only KG_LLM_ENRICHMENT_ENABLED and E2E_TEST_MODE default off. The public
// sandbox turns the owner-only and LLM-cost switches off in its own compose.

const PORT = process.env.PORT || 3010;
const RECORDS_PATH = process.env.RECORDS_PATH || '/data/trilingual_records';
const TEXTBOOK_FEATURE_ENABLED = envFlag('TEXTBOOK_FEATURE_ENABLED', true);
const KG_ENABLED = envFlag('KG_ENABLED', true);
const KG_PLANNING_ENABLED = envFlag('KG_PLANNING_ENABLED', true);
const KG_LLM_ENRICHMENT_ENABLED = envFlag('KG_LLM_ENRICHMENT_ENABLED');
const KG_INCREMENTAL_SYNC_ENABLED = envFlag('KG_INCREMENTAL_SYNC_ENABLED', true);
const CARD_ANNOTATIONS_ENABLED = envFlag('CARD_ANNOTATIONS_ENABLED', true);
const TEXTBOOK_SOURCE_ROOT = process.env.TEXTBOOK_SOURCE_ROOT || '/media/textbooks';
const TEXTBOOK_WORK_PATH = process.env.TEXTBOOK_WORK_PATH || '/data/textbooks';
const RECORDS_TIMEZONE = process.env.RECORDS_TIMEZONE || process.env.APP_TIMEZONE || process.env.TZ || 'Asia/Shanghai';
const DEFAULT_LLM_PROVIDER = 'deepseek';
const SUPPORTED_CARD_TYPES = new Set(['trilingual', 'grammar_ja', 'scenario_phrase']);
const SUPPORTED_DEEPSEEK_MODELS = new Set(['deepseek-flash', 'deepseek-v4-pro']);
// DeepSeek's 2026-09-10 change log retires V4 Flash behind this compatibility alias.
const DEEPSEEK_MODEL_ALIASES = new Map([['deepseek-v4-flash', 'deepseek-flash']]);
const DEFAULT_DEEPSEEK_BASE_URL = String(process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
const DEFAULT_DEEPSEEK_MODEL = resolveDeepSeekModel();
const DEFAULT_DEEPSEEK_TIMEOUT_MS = toNumberOr(process.env.DEEPSEEK_TIMEOUT_MS, 120000);
const DEFAULT_DEEPSEEK_THINKING = normalizeDeepSeekThinking(process.env.DEEPSEEK_THINKING || 'disabled');
const E2E_TEST_MODE = envFlag('E2E_TEST_MODE');
const SQLITE_BUSY_TIMEOUT_MS = Math.max(0, toNumberOr(process.env.SQLITE_BUSY_TIMEOUT_MS, 5000));
const SQLITE_BUSY_RETRY_MAX = Math.max(0, toNumberOr(process.env.SQLITE_BUSY_RETRY_MAX, 3));
const SQLITE_BUSY_RETRY_BASE_MS = Math.max(0, toNumberOr(process.env.SQLITE_BUSY_RETRY_BASE_MS, 25));
const GENERATION_WORKER_SHUTDOWN_TIMEOUT_MS = Math.max(
  1000,
  toNumberOr(process.env.GENERATION_WORKER_SHUTDOWN_TIMEOUT_MS, 30000)
);
// Read per request by services/dailyBrief (owner workspace only), so only the default lives here.
const DAILY_BRIEF_ENABLED_DEFAULT = true;
const SELECTION_TTS_ENABLED = envFlag('SELECTION_TTS_ENABLED', true);
const SELECTION_TTS_CACHE_PATH = process.env.SELECTION_TTS_CACHE_PATH || '/data/selection_tts_cache';
const SELECTION_TTS_MAX_CHARS = Math.max(1, toNumberOr(process.env.SELECTION_TTS_MAX_CHARS, 300));
const SELECTION_TTS_TIMEOUT_MS = Math.max(1000, toNumberOr(process.env.SELECTION_TTS_TIMEOUT_MS, 15000));
const SELECTION_TTS_MAX_CONCURRENCY = Math.max(
  1,
  toNumberOr(process.env.SELECTION_TTS_MAX_CONCURRENCY, 2)
);
const SELECTION_TTS_CACHE_TTL_HOURS = Math.max(
  1,
  toNumberOr(process.env.SELECTION_TTS_CACHE_TTL_HOURS, 168)
);
const SELECTION_TTS_CACHE_MAX_BYTES = Math.max(
  1024,
  toNumberOr(process.env.SELECTION_TTS_CACHE_MAX_BYTES, 268435456)
);
const SELECTION_TTS_MAX_RESPONSE_BYTES = Math.max(
  1024,
  toNumberOr(process.env.SELECTION_TTS_MAX_RESPONSE_BYTES, 10485760)
);
const PRONUNCIATION_OVERLAY_ENABLED = envFlag('PRONUNCIATION_OVERLAY_ENABLED', true);
const PRONUNCIATION_ACTIONS_ENABLED = envFlag('PRONUNCIATION_ACTIONS_ENABLED', true);
const PRONUNCIATION_LEGACY_RUBY_READER_ENABLED = envFlag('PRONUNCIATION_LEGACY_RUBY_READER_ENABLED', true);
const PRONUNCIATION_TELEMETRY_ENABLED = envFlag('PRONUNCIATION_TELEMETRY_ENABLED', true);
const CARD_READER_V3_SHADOW_ENABLED = envFlag('CARD_READER_V3_SHADOW_ENABLED', true);
const CARD_READER_V3_SHADOW_MAX_MARKDOWN_CHARS = Math.max(
  1000,
  toNumberOr(process.env.CARD_READER_V3_SHADOW_MAX_MARKDOWN_CHARS, 200000)
);
const CARD_READER_V3_CANARY_ENABLED = envFlag('CARD_READER_V3_CANARY_ENABLED', true);
const CARD_READER_V3_CANARY_GENERATION_IDS = parsePositiveIntegerList(
  process.env.CARD_READER_V3_CANARY_GENERATION_IDS
);
// JLM. LANGUAGE_METADATA_ENABLED gates reading the domain at all, EXTRACTION
// gates whether a second LLM call is actually issued, so stored output can be
// inspected without generating more of it. Both default on, as in production.
const LANGUAGE_METADATA_ENABLED = envFlag('LANGUAGE_METADATA_ENABLED', true);
const LANGUAGE_METADATA_EXTRACTION_ENABLED = envFlag('LANGUAGE_METADATA_EXTRACTION_ENABLED', true);
// JLM-A2 changes the persisted Markdown shape for new cards. It is effective
// only when the sidecar metadata domain and its extractor are both enabled, so
// disabling either upstream capability restores the legacy prompt contract.
const LANGUAGE_METADATA_A2_ENABLED = LANGUAGE_METADATA_ENABLED
  && LANGUAGE_METADATA_EXTRACTION_ENABLED
  && envFlag('LANGUAGE_METADATA_A2_ENABLED', true);
const LANGUAGE_METADATA_TIMEOUT_MS = Math.max(
  1000,
  toNumberOr(process.env.LANGUAGE_METADATA_TIMEOUT_MS, 20000)
);

function toNumberOr(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function parsePositiveIntegerList(value) {
  return Object.freeze(Array.from(new Set(String(value || '')
    .split(',')
    .map((item) => Number(item.trim()))
    .filter((item) => Number.isSafeInteger(item) && item > 0))));
}

function normalizeLlmProvider() {
  return 'deepseek';
}

function normalizeCardType(cardType) {
  const normalized = String(cardType || 'trilingual').trim().toLowerCase();
  return SUPPORTED_CARD_TYPES.has(normalized) ? normalized : 'trilingual';
}

function normalizeSourceMode(sourceMode) {
  const normalized = String(sourceMode || '').trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === 'selection') return 'selection';
  if (normalized === 'input') return 'input';
  if (normalized === 'ocr') return 'ocr';
  return normalized;
}

function sanitizeDeepSeekModelName(modelName) {
  const model = String(modelName || '').trim();
  return SUPPORTED_DEEPSEEK_MODELS.has(model) ? model : DEEPSEEK_MODEL_ALIASES.get(model) || '';
}

function resolveDeepSeekModel(modelOverride) {
  const override = String(modelOverride ?? '').trim();
  const configured = override || String(process.env.DEEPSEEK_MODEL || '').trim();
  if (!configured) return 'deepseek-flash';
  const model = sanitizeDeepSeekModelName(configured);
  if (model) return model;
  throw Object.assign(new Error('Unsupported DeepSeek model; use deepseek-flash or deepseek-v4-pro'), {
    code: 'DEEPSEEK_MODEL_INVALID',
    status: override ? 400 : 500,
  });
}

function normalizeDeepSeekThinking(value) {
  return String(value || '').trim().toLowerCase() === 'enabled' ? 'enabled' : 'disabled';
}

function tzOffsetClause(tz = RECORDS_TIMEZONE, now = new Date()) {
  try {
    const local = new Date(now.toLocaleString('en-US', { timeZone: tz }));
    const utc = new Date(now.toLocaleString('en-US', { timeZone: 'UTC' }));
    const mins = Math.round((local - utc) / 60000);
    return `${mins >= 0 ? '+' : '-'}${Math.abs(mins)} minutes`;
  } catch (_err) {
    return '+0 minutes';
  }
}

module.exports = {
  PORT,
  RECORDS_PATH,
  TEXTBOOK_FEATURE_ENABLED,
  KG_ENABLED,
  KG_PLANNING_ENABLED,
  KG_LLM_ENRICHMENT_ENABLED,
  KG_INCREMENTAL_SYNC_ENABLED,
  CARD_ANNOTATIONS_ENABLED,
  TEXTBOOK_SOURCE_ROOT,
  TEXTBOOK_WORK_PATH,
  RECORDS_TIMEZONE,
  DEFAULT_LLM_PROVIDER,
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_DEEPSEEK_MODEL,
  DEFAULT_DEEPSEEK_TIMEOUT_MS,
  DEFAULT_DEEPSEEK_THINKING,
  E2E_TEST_MODE,
  SQLITE_BUSY_TIMEOUT_MS,
  SQLITE_BUSY_RETRY_MAX,
  SQLITE_BUSY_RETRY_BASE_MS,
  GENERATION_WORKER_SHUTDOWN_TIMEOUT_MS,
  DAILY_BRIEF_ENABLED_DEFAULT,
  SELECTION_TTS_ENABLED,
  SELECTION_TTS_CACHE_PATH,
  SELECTION_TTS_MAX_CHARS,
  SELECTION_TTS_TIMEOUT_MS,
  SELECTION_TTS_MAX_CONCURRENCY,
  SELECTION_TTS_CACHE_TTL_HOURS,
  SELECTION_TTS_CACHE_MAX_BYTES,
  SELECTION_TTS_MAX_RESPONSE_BYTES,
  PRONUNCIATION_OVERLAY_ENABLED,
  PRONUNCIATION_ACTIONS_ENABLED,
  PRONUNCIATION_LEGACY_RUBY_READER_ENABLED,
  PRONUNCIATION_TELEMETRY_ENABLED,
  CARD_READER_V3_SHADOW_ENABLED,
  CARD_READER_V3_SHADOW_MAX_MARKDOWN_CHARS,
  CARD_READER_V3_CANARY_ENABLED,
  CARD_READER_V3_CANARY_GENERATION_IDS,
  LANGUAGE_METADATA_ENABLED,
  LANGUAGE_METADATA_EXTRACTION_ENABLED,
  LANGUAGE_METADATA_A2_ENABLED,
  LANGUAGE_METADATA_TIMEOUT_MS,
  SUPPORTED_CARD_TYPES,
  SUPPORTED_DEEPSEEK_MODELS,
  toNumberOr,
  parsePositiveIntegerList,
  normalizeLlmProvider,
  normalizeCardType,
  normalizeSourceMode,
  sanitizeDeepSeekModelName,
  resolveDeepSeekModel,
  normalizeDeepSeekThinking,
  tzOffsetClause,
};
