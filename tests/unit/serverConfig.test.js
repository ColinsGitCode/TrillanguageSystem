'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

delete process.env.KG_ENABLED;
delete process.env.KG_PLANNING_ENABLED;
delete process.env.KG_INCREMENTAL_SYNC_ENABLED;
delete process.env.KG_LLM_ENRICHMENT_ENABLED;
delete process.env.CARD_ANNOTATIONS_ENABLED;
delete process.env.LANGUAGE_METADATA_ENABLED;
delete process.env.LANGUAGE_METADATA_EXTRACTION_ENABLED;
delete process.env.LANGUAGE_METADATA_A2_ENABLED;

const cfg = require('../../lib/serverConfig');

test('KG core and planning are on by default; LLM enrichment stays off', () => {
  assert.equal(cfg.KG_ENABLED, true);
  assert.equal(cfg.KG_PLANNING_ENABLED, true);
  assert.equal(cfg.KG_LLM_ENRICHMENT_ENABLED, false);
});

test('card annotations are the default runtime path', () => {
  assert.equal(cfg.CARD_ANNOTATIONS_ENABLED, true);
});

test('JLM metadata and A2 cutover are on by default, as in production', () => {
  assert.equal(cfg.LANGUAGE_METADATA_ENABLED, true);
  assert.equal(cfg.LANGUAGE_METADATA_EXTRACTION_ENABLED, true);
  assert.equal(cfg.LANGUAGE_METADATA_A2_ENABLED, true);
});

test('A2 stays off when either upstream metadata switch is turned off', () => {
  for (const off of ['LANGUAGE_METADATA_ENABLED', 'LANGUAGE_METADATA_EXTRACTION_ENABLED']) {
    const result = spawnSync(process.execPath, ['-e', "process.stdout.write(String(require('./lib/serverConfig').LANGUAGE_METADATA_A2_ENABLED))"], {
      cwd: require('node:path').join(__dirname, '../..'),
      env: { ...process.env, [off]: '0', LANGUAGE_METADATA_A2_ENABLED: '1' },
      encoding: 'utf8',
    });
    assert.equal(result.stdout, 'false', off);
  }
});

test.describe('serverConfig.toNumberOr', () => {
  test.it('parses numeric strings and numbers', () => {
    assert.equal(cfg.toNumberOr('5', 0), 5);
    assert.equal(cfg.toNumberOr(42, 0), 42);
  });

  test.it('keeps a finite zero rather than the fallback', () => {
    assert.equal(cfg.toNumberOr(0, 9), 0);
  });

  test.it('falls back for non-numeric input', () => {
    assert.equal(cfg.toNumberOr('abc', 7), 7);
    assert.equal(cfg.toNumberOr(undefined, 3), 3);
    assert.equal(cfg.toNumberOr(NaN, 1), 1);
  });
});

test.describe('serverConfig.parsePositiveIntegerList', () => {
  test.it('keeps unique positive generation ids only', () => {
    assert.deepEqual(cfg.parsePositiveIntegerList('1040, 1039, nope, -1, 1040, 0'), [1040, 1039]);
  });
});

test.describe('serverConfig.normalizeCardType', () => {
  test.it('keeps grammar_ja', () => {
    assert.equal(cfg.normalizeCardType('grammar_ja'), 'grammar_ja');
    assert.equal(cfg.normalizeCardType('  GRAMMAR_JA '), 'grammar_ja');
  });

  test.it('keeps scenario_phrase', () => {
    assert.equal(cfg.normalizeCardType('scenario_phrase'), 'scenario_phrase');
    assert.equal(cfg.normalizeCardType('  SCENARIO_PHRASE '), 'scenario_phrase');
  });

  test.it('defaults everything else to trilingual', () => {
    assert.equal(cfg.normalizeCardType('trilingual'), 'trilingual');
    assert.equal(cfg.normalizeCardType('weird'), 'trilingual');
    assert.equal(cfg.normalizeCardType(''), 'trilingual');
    assert.equal(cfg.normalizeCardType(undefined), 'trilingual');
  });
});

test.describe('serverConfig.normalizeSourceMode', () => {
  test.it('recognises the known modes case-insensitively', () => {
    assert.equal(cfg.normalizeSourceMode('selection'), 'selection');
    assert.equal(cfg.normalizeSourceMode('INPUT'), 'input');
    assert.equal(cfg.normalizeSourceMode('Ocr'), 'ocr');
  });

  test.it('returns null for empty input', () => {
    assert.equal(cfg.normalizeSourceMode(''), null);
    assert.equal(cfg.normalizeSourceMode(undefined), null);
  });

  test.it('passes through other non-empty values lowercased', () => {
    assert.equal(cfg.normalizeSourceMode('Custom'), 'custom');
  });
});

test.describe('serverConfig.deepseek defaults', () => {
  test.it('uses DeepSeek as the only normalized provider', () => {
    assert.equal(cfg.DEFAULT_LLM_PROVIDER, 'deepseek');
    assert.equal(cfg.normalizeLlmProvider(), 'deepseek');
    assert.equal(cfg.normalizeLlmProvider('gemini'), 'deepseek');
    assert.equal(cfg.normalizeLlmProvider('local'), 'deepseek');
  });

  test.it('defaults to DeepSeek Flash', () => {
    assert.equal(cfg.DEFAULT_DEEPSEEK_MODEL, 'deepseek-flash');
    assert.equal(cfg.DEFAULT_DEEPSEEK_BASE_URL, 'https://api.deepseek.com');
  });

  test.it('sanitizes DeepSeek model names and rejects legacy Gemini aliases', () => {
    assert.equal(cfg.sanitizeDeepSeekModelName('deepseek-v4-flash'), 'deepseek-flash');
    assert.equal(cfg.sanitizeDeepSeekModelName('  deepseek-flash  '), 'deepseek-flash');
    assert.equal(cfg.sanitizeDeepSeekModelName('  deepseek-v4-pro  '), 'deepseek-v4-pro');
    assert.equal(cfg.sanitizeDeepSeekModelName('gemini-cli'), '');
    assert.equal(cfg.sanitizeDeepSeekModelName('gemini-3-flash-preview'), '');
    assert.equal(cfg.sanitizeDeepSeekModelName(''), '');
  });

  test.it('resolves DeepSeek model override before env default', () => {
    const saved = process.env.DEEPSEEK_MODEL;
    process.env.DEEPSEEK_MODEL = 'deepseek-v4-pro';
    try {
      assert.equal(cfg.resolveDeepSeekModel('deepseek-v4-flash'), 'deepseek-flash');
      assert.equal(cfg.resolveDeepSeekModel('deepseek-flash'), 'deepseek-flash');
      assert.throws(() => cfg.resolveDeepSeekModel('gemini-3-pro'), {
        code: 'DEEPSEEK_MODEL_INVALID', status: 400,
      });
      assert.equal(cfg.resolveDeepSeekModel(''), 'deepseek-v4-pro');
      assert.equal(cfg.resolveDeepSeekModel('   '), 'deepseek-v4-pro');
    } finally {
      if (saved === undefined) delete process.env.DEEPSEEK_MODEL;
      else process.env.DEEPSEEK_MODEL = saved;
    }
  });

  test.it('rejects invalid environment models at startup instead of silently falling back', () => {
    const result = spawnSync(process.execPath, ['-e', "require('./lib/serverConfig')"], {
      cwd: require('node:path').resolve(__dirname, '../..'),
      env: { ...process.env, DEEPSEEK_MODEL: 'deepseek-typo' }, encoding: 'utf8',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /DEEPSEEK_MODEL_INVALID/u);
  });
});

test.describe('serverConfig timezone helpers', () => {
  test.it('exports the configured records timezone', () => {
    assert.equal(typeof cfg.RECORDS_TIMEZONE, 'string');
    assert.ok(cfg.RECORDS_TIMEZONE.length > 0);
  });

  test.it('builds a SQLite minute modifier for Asia/Shanghai', () => {
    assert.equal(cfg.tzOffsetClause('Asia/Shanghai', new Date('2026-06-19T00:00:00Z')), '+480 minutes');
  });

  test.it('falls back to UTC for invalid timezone names', () => {
    assert.equal(cfg.tzOffsetClause('Not/AZone', new Date('2026-06-19T00:00:00Z')), '+0 minutes');
  });
});
