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
const { openRelease, scriptHash } = require('../../services/handbooks/nurseryAudio');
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

test('audio rollout verifies manifest and clip bytes; supports HEAD and Safari byte probes only for the owner', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nursery-audio-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dir = path.join(root, 'personal-handbooks/nursery/core-30-audio-v1');
  await fs.mkdir(dir, { recursive: true });
  const bytes = Buffer.from('RIFFfixture');
  const hash = input => createHash('sha256').update(input).digest('hex');
  const name = '001-normal.wav';
  const manifest = JSON.stringify({ clips: { [name]: { sha256: hash(bytes), bytes: bytes.length } } });
  const env = { NURSERY_HANDBOOK_ENABLED: 'true', TEXTBOOK_SOURCE_ROOT: root };
  const policy = { mode: 'owner' };
  const app = express();
  const original = '<html><main>Fixture</main></html>';
  app.use(createNurseryHandbookRouter(policy, { env, readPage: async () => original,
    readRelease: base => openRelease(base, hash(manifest)) }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port + '/handbook/nursery';
  const clip = url + '/audio/v1/' + name;
  assert.equal(await (await fetch(url)).text(), original);
  await fs.writeFile(path.join(dir, 'manifest.json'), manifest);
  await fs.writeFile(path.join(dir, name), bytes);
  const page = await fetch(url);
  const body = await page.text();
  assert.ok(page.headers.get('content-security-policy').includes("media-src 'self'"));
  const source = body.match(/<script>([\s\S]+)<\/script>/)[1];
  assert.equal(createHash('sha256').update(source).digest('base64'), scriptHash);
  assert.ok(page.headers.get('content-security-policy').includes(scriptHash));
  const head = await fetch(clip, { method: 'HEAD' });
  assert.equal(head.headers.get('content-length'), String(bytes.length));
  assert.equal(head.headers.get('accept-ranges'), 'bytes');
  const probe = await fetch(clip, { headers: { Range: 'bytes=0-1' } });
  assert.equal(probe.status, 206);
  assert.equal(probe.headers.get('content-range'), 'bytes 0-1/' + bytes.length);
  assert.equal(await probe.text(), 'RI');
  assert.equal((await fetch(clip, { headers: { Range: 'bytes=9999-' } })).status, 416);
  assert.equal((await fetch(url + '/audio/v1/031-normal.wav')).status, 404);
  policy.mode = 'sandbox';
  assert.equal((await fetch(clip)).status, 404);
  policy.mode = 'owner';
  env.NURSERY_HANDBOOK_ENABLED = 'false';
  assert.equal((await fetch(clip)).status, 404);
  env.NURSERY_HANDBOOK_ENABLED = 'true';
  await fs.writeFile(path.join(dir, name), 'changed');
  assert.equal((await fetch(clip)).status, 503);
  await fs.writeFile(path.join(dir, 'manifest.json'), '{}');
  assert.equal(await (await fetch(url)).text(), original);
});

test('private release route denies before reading, handles a missing release and never exposes siblings', async t => {
  const policy = { mode: 'owner' };
  const env = { NURSERY_HANDBOOK_ENABLED: 'false' };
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

test('the handbook is on by default for the owner workspace only', () => {
  const { nurseryEnabled } = require('../../services/handbooks/nursery');
  assert.equal(nurseryEnabled({ mode: 'owner' }, {}), true);
  assert.equal(nurseryEnabled({ mode: 'owner' }, { NURSERY_HANDBOOK_ENABLED: 'off' }), false);
  assert.equal(nurseryEnabled({ mode: 'sandbox' }, {}), false);
});
