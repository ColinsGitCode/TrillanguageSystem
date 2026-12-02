'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const { readReviewedPage } = require('../../services/handbooks/nursery');
const { createNurseryHandbookRouter } = require('../../routes/nurseryHandbook');

test('reader accepts the pinned document only and rejects redirected directories', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nursery-fixture-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dir = path.join(root, 'personal-handbooks/nursery/core-30-v1');
  const bytes = Buffer.from('<html lang="ja"><title>Fixture</title></html>');
  const digest = createHash('sha256').update(bytes).digest('hex');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'study.html'), bytes);
  assert.deepEqual(await readReviewedPage(root, digest), bytes);
  await assert.rejects(readReviewedPage(root));
  await fs.rename(dir, dir + '-other');
  await fs.symlink(dir + '-other', dir);
  await assert.rejects(readReviewedPage(root, digest));
});

test('private release route denies before reading, handles a missing release and never exposes siblings', async t => {
  const policy = { mode: 'owner' };
  const env = {};
  let reads = 0;
  const app = express();
  app.use(createNurseryHandbookRouter(policy, { env, readPage: async () => {
    if (++reads > 1) throw new Error('private/path');
    return Buffer.from('<main>Fixture</main>');
  } }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port + '/handbook/nursery';
  assert.equal((await fetch(url)).status, 404);
  env.NURSERY_HANDBOOK_ENABLED = 'true';
  policy.mode = 'sandbox';
  assert.equal((await fetch(url)).status, 404);
  assert.equal(reads, 0);
  policy.mode = 'owner';
  const ok = await fetch(url);
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('Content-Security-Policy'), /default-src 'none'/);
  assert.match(ok.headers.get('cache-control'), /no-store/);
  assert.equal(await ok.text(), '<main>Fixture</main>');
  assert.equal((await fetch(url + '/core-30.json')).status, 404);
  const failure = await fetch(url);
  assert.equal(failure.status, 503);
  assert.doesNotMatch(await failure.text(), /private\/path/);
});
