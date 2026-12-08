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

module.exports = {
  nowIso,
  sha256,
  stableJson,
};
