'use strict';

const fs = require('node:fs');
const path = require('node:path');

// The original starter dictionary is seed data of local_dictionary_entries,
// versioned with the schema like database/schema.sql.
const CATALOG_PATH = path.join(__dirname, '../../../database/seeds/local-en-ja-zh-v2.json');

function readCatalog(filePath = CATALOG_PATH) {
  const payload = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!payload || typeof payload !== 'object' || !payload.version || !Array.isArray(payload.entries)) {
    throw new Error(`Invalid local dictionary catalog: ${filePath}`);
  }
  return payload;
}

module.exports = {
  CATALOG_PATH,
  readCatalog,
};
