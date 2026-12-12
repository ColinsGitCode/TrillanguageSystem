'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { api, resetState, closeServer, dbService } = require('./_harness');
const { serverInstance } = require('../../server.js');

// node:http sends the path as written; fetch and URL would normalize "." away.
function rawGet(requestPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port: serverInstance.address().port, path: requestPath, headers }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
    });
    request.on('error', reject);
    request.end();
  });
}

test.before(() => resetState());
test.after(async () => { await closeServer(); });

test.describe('/api/folders + /api/records/by-file', () => {
  test.beforeEach(() => resetState());

  for (const byFile of [false, true]) {
    test.it(`keeps shared files until the last owner is removed (by ${byFile ? 'file' : 'id'})`, async () => {
      const folder = byFile ? '20260108' : '20260109';
      const dir = path.join(process.env.RECORDS_PATH, folder);
      fs.mkdirSync(dir, { recursive: true });
      const paths = ['shared.md', 'shared.html', 'shared.meta.json', 'shared_en_1.mp3'].map(name => path.join(dir, name));
      for (const file of paths) fs.writeFileSync(file, 'fixture');
      const add = dbService.db.prepare(`
        INSERT INTO generations (phrase, llm_provider, folder_name, base_filename, md_file_path,
          html_file_path, meta_file_path, markdown_content, content_hash)
        VALUES ('shared', 'fixture', ?, 'shared', ?, ?, ?, 'fixture', ?)
      `);
      const insert = () => add.run(folder, ...paths.slice(0, 3), 'a'.repeat(64)).lastInsertRowid;
      const first = insert();
      const last = insert();
      const firstDelete = await api('DELETE', byFile
        ? `/api/records/by-file?folder=${folder}&base=shared`
        : `/api/records/${first}`);
      assert.equal(firstDelete.status, 200);
      assert.equal(firstDelete.body.deletedFiles, 0);
      const survivor = byFile ? first : last;
      assert.ok(dbService.getGenerationById(survivor));
      assert.equal(dbService.getGenerationById(byFile ? last : first), null);
      for (const file of paths) assert.ok(fs.existsSync(file));
      const finalDelete = await api('DELETE', `/api/records/${survivor}`);
      assert.equal(finalDelete.status, 200);
      assert.equal(finalDelete.body.deletedFiles, paths.length);
      for (const file of paths) assert.equal(fs.existsSync(file), false);
    });
  }

  test.it('checks exact paths independently of the folder and basename lookup', async () => {
    const folder = '20260111';
    const dir = path.join(process.env.RECORDS_PATH, folder);
    fs.mkdirSync(dir, { recursive: true });
    const markdown = path.join(dir, 'one.md');
    const html = path.join(dir, 'one.html');
    fs.writeFileSync(markdown, 'shared');
    fs.writeFileSync(html, 'private');
    const insert = dbService.db.prepare(`
      INSERT INTO generations (phrase, llm_provider, folder_name, base_filename, md_file_path,
        html_file_path, markdown_content, content_hash)
      VALUES ('fixture', 'fixture', ?, ?, ?, ?, 'fixture', ?)
    `);
    const id = insert.run(folder, 'one', markdown, html, 'c'.repeat(64)).lastInsertRowid;
    insert.run(folder, 'two', markdown, path.join(dir, 'two.html'), 'd'.repeat(64));
    const removed = await api('DELETE', `/api/records/${id}`);
    assert.equal(removed.body.deletedFiles, 1);
    assert.equal(fs.existsSync(html), false);
    assert.equal(fs.readFileSync(markdown, 'utf8'), 'shared');
  });

  test.it('legacy fallback removes orphans but not audio owned under a different base', async () => {
    const folder = '20260110';
    const dir = path.join(process.env.RECORDS_PATH, folder);
    fs.mkdirSync(dir, { recursive: true });
    const files = ['legacy.md', 'legacy_en_1.mp3', 'legacy_old_en_1.mp3'].map(name => path.join(dir, name));
    for (const file of files) fs.writeFileSync(file, 'test');
    const id = dbService.db.prepare(`
      INSERT INTO generations (phrase, llm_provider, folder_name, base_filename, md_file_path,
        html_file_path, markdown_content, content_hash)
      VALUES ('old', 'fixture', ?, 'legacy_old', 'old.md', 'old.html', 'fixture', ?)
    `).run(folder, 'b'.repeat(64)).lastInsertRowid;
    dbService.db.prepare(`INSERT INTO audio_files
      (generation_id, language, text, filename_suffix, file_path) VALUES (?, 'en', 'test', '_en_1', ?)`)
      .run(id, files[2]);
    const result = await api('DELETE', `/api/records/by-file?folder=${folder}&base=legacy`);
    assert.equal(result.status, 200);
    assert.equal(result.body.recordDeleted, false);
    assert.deepEqual(files.map(file => fs.existsSync(file)), [false, false, true]);
  });

  test.it('GET /api/folders returns an array', async () => {
    const response = await api('GET', '/api/folders');
    assert.equal(response.status, 200);
    assert.ok(Array.isArray(response.body.folders));
  });

  test.it('retires legacy highlight and shadow-read endpoints', async () => {
    const requests = [
      ['GET', '/api/highlights/by-file?folder=20260101&base=hello&sourceHash=h1'],
      ['PUT', '/api/highlights/by-file', { body: {} }],
      ['DELETE', '/api/highlights/by-file?folder=20260101&base=hello&sourceHash=h1'],
      ['GET', '/api/annotations/shadow-status'],
    ];
    for (const [method, url, options] of requests) {
      const response = await api(method, url, options);
      assert.equal(response.status, 404);
    }
  });

  test.it('GET /api/records/by-file rejects a missing base', async () => {
    const response = await api('GET', '/api/records/by-file?folder=only');
    assert.equal(response.status, 400);
  });
});

test.describe('/api/folders/:folder/files/:file', () => {
  const records = process.env.RECORDS_PATH;
  const audio = Buffer.alloc(2048, 7);
  test.before(() => {
    fs.mkdirSync(path.join(records, '20260101'), { recursive: true });
    fs.mkdirSync(path.join(records, '20260101x'), { recursive: true });
    fs.writeFileSync(path.join(records, '20260101', 'clip_ja_1.wav'), audio);
    fs.writeFileSync(path.join(records, '20260101x', 'secret.md'), 'sibling folder');
    fs.writeFileSync(path.join(records, 'root-secret.db'), 'records root');
  });

  // A directory outside the records root, reachable only through symlinks.
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'records-outside-'));
  test.before(() => {
    fs.writeFileSync(path.join(outside, 'outside.md'), 'outside secret');
    fs.writeFileSync(path.join(outside, 'outside.wav'), 'outside secret');
    fs.symlinkSync(outside, path.join(records, 'linkdir'), 'dir');
    fs.symlinkSync(path.join(outside, 'outside.md'), path.join(records, '20260101', 'escape.md'));
    fs.symlinkSync(path.join(outside, 'outside.wav'), path.join(records, '20260101', 'escape_ja_1.wav'));
    fs.symlinkSync(path.join(records, 'root-secret.db'), path.join(records, '20260101', 'root_ja_1.wav'));
    fs.symlinkSync('clip_ja_1.wav', path.join(records, '20260101', 'alias_ja_1.wav'));
  });
  test.after(() => fs.rmSync(outside, { recursive: true, force: true }));

  test.it('streams card audio with byte ranges and a short private cache', async () => {
    const full = await rawGet('/api/folders/20260101/files/clip_ja_1.wav');
    assert.equal(full.status, 200);
    assert.equal(full.headers['content-type'], 'audio/wav');
    assert.equal(full.headers['accept-ranges'], 'bytes');
    assert.equal(full.headers['cache-control'], 'private, max-age=600');
    assert.ok(full.headers.etag);
    assert.equal(full.body.length, audio.length);

    // Safari plays media only from a server that answers range requests.
    const range = await rawGet('/api/folders/20260101/files/clip_ja_1.wav', { Range: 'bytes=0-1' });
    assert.equal(range.status, 206);
    assert.equal(range.headers['content-range'], `bytes 0-1/${audio.length}`);
    assert.equal(range.body.length, 2);

    const revalidated = await rawGet('/api/folders/20260101/files/clip_ja_1.wav', { 'If-None-Match': full.headers.etag });
    assert.equal(revalidated.status, 304);
  });

  test.it('serves card text as an inert document', async () => {
    fs.writeFileSync(path.join(records, '20260101', 'card.md'), '# Card\n\n<img src=x onerror="alert(1)">');
    const response = await rawGet('/api/folders/20260101/files/card.md');
    assert.equal(response.status, 200);
    assert.match(response.body.toString(), /^# Card/);
    assert.equal(response.headers['content-security-policy'], "default-src 'none'; frame-ancestors 'none'; sandbox");
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
    // Audio keeps its own headers and is played from page and Blob URLs.
    const clip = await rawGet('/api/folders/20260101/files/clip_ja_1.wav');
    assert.equal(clip.headers['content-security-policy'], undefined);
  });

  test.it('never reads outside the named folder', async () => {
    for (const requestPath of [
      '/api/folders/20260101/files/..%2F20260101x%2Fsecret.md',
      '/api/folders/./files/root-secret.db',
      '/api/folders/%2E/files/root-secret.db',
      '/api/folders/20260101/files/..%2Froot-secret.db',
    ]) {
      const response = await rawGet(requestPath);
      assert.equal(response.status, 404, requestPath);
      assert.equal(response.body.toString().includes('records root'), false, requestPath);
      assert.equal(response.body.toString().includes('sibling folder'), false, requestPath);
    }
  });

  test.it('does not follow a folder or file link out of its folder', async () => {
    for (const requestPath of [
      '/api/folders/linkdir/files/outside.md',
      '/api/folders/linkdir/files/outside.wav',
      '/api/folders/20260101/files/escape.md',
      '/api/folders/20260101/files/escape_ja_1.wav',
      '/api/folders/20260101/files/root_ja_1.wav',
    ]) {
      const response = await rawGet(requestPath);
      assert.equal(response.status, 404, requestPath);
      assert.equal(response.body.toString().includes('outside secret'), false, requestPath);
      assert.equal(response.body.toString().includes('records root'), false, requestPath);
    }
    const listing = await api('GET', '/api/folders/linkdir/files');
    assert.deepEqual(listing.body.files, []);
    // A link that stays inside its folder is an ordinary file.
    const alias = await rawGet('/api/folders/20260101/files/alias_ja_1.wav');
    assert.equal(alias.status, 200);
    assert.equal(alias.body.length, audio.length);
  });

  test.it('answers an unsatisfiable range with 416, and only a missing file with 404', async () => {
    const unsatisfiable = await rawGet('/api/folders/20260101/files/clip_ja_1.wav', { Range: `bytes=${audio.length}-` });
    assert.equal(unsatisfiable.status, 416);
    assert.equal(unsatisfiable.headers['content-range'], `bytes */${audio.length}`);
    const missing = await rawGet('/api/folders/20260101/files/missing_ja_1.wav', { Range: 'bytes=0-1' });
    assert.equal(missing.status, 404);
  });
});
