'use strict';

const crypto = require('node:crypto');

function nowIso() {
  return new Date().toISOString();
}

// JSON with sorted object keys, so equal values always hash the same.
function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

// The English and Japanese Study Item content hashes of one expression row.
function expressionHashes(row) {
  return {
    en: sha256(stableJson({
      kind: 'textbook_en',
      official: row.official_en_text,
      cue: row.zh_cue_text,
    })),
    ja: sha256(stableJson({
      kind: 'textbook_ja',
      official: row.official_ja_text,
      ruby: row.ja_ruby_html,
      cue: row.zh_cue_text,
    })),
  };
}

// Recomputes only the direction whose inputs changed, so an edit to the
// Japanese text leaves the English unit (and its review history) untouched.
function applyAffectedExpressionHashes(row, changedColumns) {
  const hashes = expressionHashes(row);
  const changesEnglish = changedColumns.has('official_en_text') || changedColumns.has('zh_cue_text');
  const changesJapanese = changedColumns.has('official_ja_text')
    || changedColumns.has('ja_ruby_html')
    || changedColumns.has('zh_cue_text');
  return {
    en: changesEnglish ? hashes.en : row.en_unit_hash,
    ja: changesJapanese ? hashes.ja : row.ja_unit_hash,
  };
}

module.exports = {
  applyAffectedExpressionHashes,
  expressionHashes,
  nowIso,
  sha256,
  stableJson,
};
