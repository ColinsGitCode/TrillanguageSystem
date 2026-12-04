'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parseFlag } = require('../../lib/envFlag');

const entry = 'personal-handbooks/nursery/core-30-v1/study.html';
const reviewedHash = 'd7cc69391e72e2e336b406a1251a6bce0eb7a740ac399f614338dba7e3ad42b4';

function nurseryEnabled(policy, env = process.env) {
  return policy?.mode === 'owner' && parseFlag(env.NURSERY_HANDBOOK_ENABLED, true);
}

async function readBounded(root, relative, limit) {
  if (!root) throw new Error('SOURCE_UNAVAILABLE');
  const base = await fs.realpath(root);
  const file = path.join(base, relative);
  if (await fs.realpath(file) !== file) throw new Error('SOURCE_UNAVAILABLE');
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size > limit) throw new Error('SOURCE_UNAVAILABLE');
  return fs.readFile(file);
}

async function readPinned(root, relative, digest, limit) {
  const bytes = await readBounded(root, relative, limit);
  if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('SOURCE_UNAVAILABLE');
  return bytes;
}

function readReviewedPage(root, digest = reviewedHash) {
  return readPinned(root, entry, digest, 128 * 1024);
}

module.exports = { nurseryEnabled, readReviewedPage, readPinned, readBounded };
