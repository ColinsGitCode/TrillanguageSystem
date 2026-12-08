'use strict';

// Value helpers shared by storage and the card domains. They have no
// dependencies on any service, so storage can use them without depending on
// data preparation or generation.

const crypto = require('node:crypto');

function normalizeMarkdown(markdown) {
  return String(markdown || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function contentHash(markdown) {
  return sha256(normalizeMarkdown(markdown));
}

function folderNameToGenerationDate(folderName) {
  const match = String(folderName || '').match(/^(\d{4})(\d{2})(\d{2})$/u);
  if (!match) return null;
  const [, year, month, day] = match;
  const date = new Date(`${year}-${month}-${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return null;
  if (date.toISOString().slice(0, 10) !== `${year}-${month}-${day}`) return null;
  return `${year}-${month}-${day}`;
}

function normalizeTagValue(value) {
  return String(value || '').normalize('NFKC').trim().toLocaleLowerCase('und');
}

module.exports = {
  contentHash,
  folderNameToGenerationDate,
  normalizeMarkdown,
  normalizeTagValue,
  sha256,
};
