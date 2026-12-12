'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const express = require('express');
const { inspect, change } = require('../../scripts/handbooks/lessonPack');
const { createNurseryHandbookRouter } = require('../../routes/nurseryHandbook');

const hash = b => createHash('sha256').update(b).digest('hex');
async function fixture(dir, slug, title, n) {
  const audio = {};
  await fs.mkdir(path.join(dir, 'audio'), { recursive: true });
  for (const speed of ['normal', 'slow']) {
    const b = Buffer.alloc(speed === 'normal' ? 60 : 64);
    b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
    b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(24000, 24); b.writeUInt32LE(48000, 28);
    b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(b.length - 44, 40);
    await fs.writeFile(path.join(dir, 'audio', 'word-031-' + speed + '.wav'), b);
    audio[speed] = { bytes: b.length, sha256: hash(b) };
  }
  const item = { id: 'word-031', kind: '表达', topic: 'Sample', ja: '例', cue: '<script>unsafe()</script>', reading: 'れい', note: 'Note', audio };
  await fs.writeFile(path.join(dir, 'lesson.json'), JSON.stringify({ format: 'nursery-lesson/v1', slug, title, intro: 'Demo', order: n, units: [item] }));
  return (await inspect(dir)).digest;
}

test('one running reader: add third lesson, promote, reject a bad revision, roll back and withdraw independently', async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'nursery-live-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'source');
  await fs.mkdir(root);
  const app = express();
  const policy = { mode: 'owner' };
  app.use(createNurseryHandbookRouter(policy, { env: { TEXTBOOK_SOURCE_ROOT: root, NURSERY_HANDBOOK_ENABLED: 'true' } }));
  const srv = app.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(() => new Promise(r => srv.close(r)));
  const home = 'http://127.0.0.1:' + srv.address().port + '/handbook/nursery';
  const get = endpoint => fetch(home + endpoint);
  async function add(slug, title, order) {
    const dir = path.join(tmp, slug);
    const digest = await fixture(dir, slug, title, order);
    await change('publish', root, slug, digest, dir);
    return digest;
  }
  const first = await add('core-30', 'First', 1);
  await add('growth-play', 'Second', 2);
  const catalog = await get('/lessons');
  const catalogHtml = await catalog.text();
  const asset = catalogHtml.match(/<link rel="stylesheet" href="(\/handbook\/nursery\/assets\/[a-f0-9]+\.css)">/)[1];
  const theme = catalogHtml.match(/<script>([^<]+)<\/script>/)[1];
  const policyHeader = catalog.headers.get('content-security-policy');
  assert.ok(policyHeader.includes("'sha256-" + createHash('sha256').update(theme).digest('base64') + "'"));
  assert.doesNotMatch(policyHeader, /unsafe-inline|connect-src/);
  // Every inline script on the catalog (theme, seen progress) is allowed by its hash and nothing else.
  const inline = [...catalogHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  assert.equal(inline.length, 2);
  for (const s of inline) assert.ok(policyHeader.includes("'sha256-" + createHash('sha256').update(s).digest('base64') + "'"));
  assert.match(catalogHtml, /data-course="core-30" data-total="1"/);
  assert.match(catalogHtml, /data-course-progress hidden/);
  assert.doesNotMatch(catalogHtml, /fetch\(|XMLHttpRequest/);
  assert.match(catalogHtml, /href="\/handbook\/nursery\/lessons" class="active" aria-current="page"/);
  assert.match(catalogHtml, /class="course-card surface"[^>]+href="\/handbook\/nursery\/lessons\/core-30"/);
  assert.match(catalog.headers.get('cache-control'), /no-store/);
  const stylesheet = await fetch(new URL(asset, home));
  assert.equal(stylesheet.status, 200);
  assert.match(stylesheet.headers.get('content-type'), /text\/css/);
  assert.match(stylesheet.headers.get('cache-control'), /private.*immutable/);
  assert.match(await stylesheet.text(), /--color-primary:/);
  const core = await (await get('')).text();
  assert.equal(core, await (await get('/lessons/core-30')).text());
  assert.match(core, /nursery-core-word-031/);
  assert.match(core, /&lt;script&gt;unsafe/);
  assert.doesNotMatch(core, /<script>unsafe/);
  const second = await (await get('/lessons/growth-play')).text();
  assert.doesNotMatch(second, /lesson-next/);
  // Publishing or withdrawing a lesson changes only the catalog-derived "下一课" link of the lesson before it.
  const withoutEnd = html => html.replace(/<nav class="lesson-end"[^]*?<\/nav>/, '');
  const checkOthers = async () => {
    assert.equal(await (await get('')).text(), core);
    assert.equal(withoutEnd(await (await get('/lessons/growth-play')).text()), withoutEnd(second));
  };
  const rev = await add('extra', 'Third', 3);
  assert.match(await (await get('/lessons')).text(), /Third/);
  assert.match(await (await get('/lessons/growth-play')).text(), /<a class="lesson-next" href="\/handbook\/nursery\/lessons\/extra">下一课：Third<svg/);
  const media = '/lessons/extra/audio/' + rev + '/word-031-slow.wav';
  assert.equal((await get(media)).status, 200);
  assert.equal((await fetch(home + media, { headers: { Range: 'bytes=0-1' } })).status, 206);
  await checkOthers();
  const next = await add('extra', 'Updated', 3);
  assert.equal((await get(media)).status, 404);
  assert.match(await (await get('/lessons/extra')).text(), /Updated/);
  await assert.rejects(change('withdraw', root, 'extra', rev));
  await fs.writeFile(path.join(tmp, 'extra/audio/word-031-slow.wav'), 'damaged');
  await assert.rejects(change('publish', root, 'extra', rev, path.join(tmp, 'extra')));
  assert.match(await (await get('/lessons/extra')).text(), /Updated/);
  assert.equal((await change('activate', root, 'extra', rev)).previous, next);
  assert.equal((await get(media)).status, 200);
  await change('withdraw', root, 'extra', rev);
  assert.doesNotMatch(await (await get('/lessons')).text(), /Third|Updated/);
  assert.equal((await get('/lessons/extra')).status, 404);
  assert.equal((await get(media)).status, 404);
  await checkOthers();
  assert.doesNotMatch(await (await get('/lessons/growth-play')).text(), /lesson-next/);
  policy.mode = 'sandbox';
  assert.equal((await fetch(new URL(asset, home))).status, 404);
  for (const p of ['', '/lessons', '/lessons/core-30', '/lessons/core-30/audio/' + first + '/word-031-normal.wav']) assert.equal((await get(p)).status, 404);
});

test('sentence cards are per-unit, escape private text and preserve the unit audio, mark and saved anchor', async t => {
  const { lesson, savedList } = require('../../services/handbooks/lessonViews');
  const { validateLesson } = require('../../services/handbooks/lessonLibrary');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'nursery-card-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  await fixture(tmp, 'sample', 'Demo', 1);
  const data = JSON.parse(await fs.readFile(path.join(tmp, 'lesson.json')));
  const first = data.units[0];
  data.units.push({ ...first, id: 'other' });
  const view = () => lesson({ data, digest: 'abcd' }, new Map());
  assert.doesNotMatch(view(), /class="unit-card"/);
  first.studyCard = { front: '<front>', pattern: '<pattern>', contrast: '<contrast>' };
  validateLesson(data);
  const html = view();
  assert.equal(html.match(/class="unit-card"/g).length, 1);
  assert.match(html, /id="card-word-031"/);
  assert.match(html, /<details id="item-word-031" data-clip="[^"]*\/abcd\/word-031"><summary aria-describedby/);
  assert.match(html, /data-mark-url="\/handbook\/nursery\/saved\/sample\/word-031"/);
  assert.match(savedList([{ slug: 'sample', id: first.id, token: 't' }], [data]), /sample#item-word-031/);
  for (const key of ['front', 'pattern', 'contrast']) assert.ok(html.includes('&lt;' + key + '&gt;'));
  assert.doesNotMatch(html, /<(?:front|pattern|contrast)>/);
  for (const value of [null, {}, { ...first.studyCard, contrast: ' ' }, { ...first.studyCard, front: 'x'.repeat(501) }]) {
    first.studyCard = value;
    assert.throws(() => validateLesson(data));
  }
});

test('publisher rejects duplicate units, symlinks and paths outside the library', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nursery-invalid-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const digest = await fixture(root, 'sample', 'test', 0);
  await assert.rejects(change('publish', root, '../escape', digest, root));
  const f = path.join(root, 'lesson.json');
  const lesson = JSON.parse(await fs.readFile(f));
  lesson.units.push(lesson.units[0]); await fs.writeFile(f, JSON.stringify(lesson));
  await assert.rejects(inspect(root));
  await fixture(root, 'sample', 'test', 0);
  await fs.rename(path.join(root, 'audio'), path.join(root, 'elsewhere'));
  await fs.symlink(path.join(root, 'elsewhere'), path.join(root, 'audio'));
  await assert.rejects(inspect(root));
});

test('private marks survive reopen and course revisions, stay separate by course, and never write to scheduling', async t => {
  const Database = require('better-sqlite3');
  const { createPracticeMarks } = require('../../services/handbooks/practiceMarks');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'nursery-mark-db-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'source');
  await fs.mkdir(root);
  const dbPath = path.join(tmp, 'marks.db');
  let db = new Database(dbPath);
  t.after(() => db.close());
  // This database deliberately has no scheduling, study item, or event tables.
  const mig = await fs.readFile(path.join(__dirname, '../../database/migrations/018_nursery_practice_marks.sql'), 'utf8');
  db.exec(mig); db.exec(mig);
  let store = createPracticeMarks(db);
  const marks = Object.fromEntries(['list', 'forLesson', 'save', 'remove'].map(k => [k, (...args) => store[k](...args)]));
  const env = { NURSERY_HANDBOOK_ENABLED: 'true', TEXTBOOK_SOURCE_ROOT: root };
  const policy = { mode: 'owner' };
  const app = express();
  app.use(createNurseryHandbookRouter(policy, { env, marks }));
  const srv = app.listen(0, '127.0.0.1');
  await once(srv, 'listening'); t.after(() => new Promise(r => srv.close(r)));
  const url = 'http://127.0.0.1:' + srv.address().port + '/handbook/nursery';
  const list = () => fetch(url + '/saved').then(r => r.text());
  const headers = { 'X-Nursery-Action': 'practice-mark' };
  const act = (slug, method = 'PUT', extra, id = 'word-031') => fetch(url + '/saved/' + slug + '/' + id, { method, headers: { ...headers, ...extra } });
  const pkg = async (slug, title) => {
    const dir = path.join(tmp, slug);
    const digest = await fixture(dir, slug, title, 1);
    await change('publish', root, slug, digest, dir);
    return digest;
  };
  await pkg('core-30', 'First');
  await pkg('growth-play', 'Second');
  assert.match(await list(), /清单还是空的/);
  assert.equal((await fetch(url + '/saved/core-30/word-031', { method: 'PUT' })).status, 403);
  assert.equal((await act('core-30', 'PUT', { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  for (const [slug, id] of [['missing', 'word-031'], ['core-30', 'unknown']]) assert.equal((await act(slug, 'PUT', {}, id)).status, 404);
  policy.mode = 'sandbox'; assert.equal((await act('core-30')).status, 404); assert.equal((await fetch(url + '/saved')).status, 404);
  policy.mode = 'owner'; env.NURSERY_HANDBOOK_ENABLED = 'false'; assert.equal((await act('core-30')).status, 404);
  env.NURSERY_HANDBOOK_ENABLED = 'true';
  assert.deepEqual(marks.list(), []);
  const a = await act('core-30'); assert.equal(a.status, 201); const { mark } = await a.json();
  const again = await act('core-30'); assert.equal(again.status, 200); assert.deepEqual((await again.json()).mark, mark);
  const b = (await (await act('growth-play')).json()).mark;
  assert.notEqual(b.token, mark.token);
  db.close(); db = new Database(dbPath); store = createPracticeMarks(db);
  const before = db.prepare('SELECT total_changes() n').get().n;
  const saved = await list();
  assert.match(saved, /lessons\/core-30#nursery-core-word-031/);
  assert.match(saved, /lessons\/growth-play#item-word-031/);
  assert.match(saved, /&lt;script&gt;unsafe/);
  assert.match(await (await fetch(url)).text(), /已标记 · 取消/);
  assert.equal(db.prepare('SELECT total_changes() n').get().n, before);
  const rev = await pkg('growth-play', 'Updated');
  assert.match(await list(), /Updated/);
  await change('withdraw', root, 'growth-play', rev);
  assert.match(await list(), /此学习项暂不可用/);
  assert.equal((await act('growth-play')).status, 404);
  await change('activate', root, 'growth-play', rev);
  assert.match(await list(), /lessons\/growth-play#item-word-031/);
  assert.equal((await act('core-30', 'DELETE')).status, 428);
  assert.equal((await act('core-30', 'DELETE', { 'If-Match': '"' + b.token + '"' })).status, 412);
  const drop = m => act(m.slug, 'DELETE', { 'If-Match': '"' + m.token + '"' });
  assert.equal((await drop(mark)).status, 200);
  assert.equal((await drop(mark)).status, 200);
  const newMark = (await (await act('core-30')).json()).mark;
  assert.equal((await drop(mark)).status, 412);
  await drop(newMark); await change('withdraw', root, 'growth-play', rev); await drop(b);
  assert.deepEqual(marks.list(), []);
});

test('full learning card is opt-in, gated, revision-bound and only references units in its own lesson', async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'nursery-full-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const pack = path.join(tmp, 'pack'), root = path.join(tmp, 'source');
  await fs.mkdir(root);
  await fixture(pack, 'sample', 'Demo', 1);
  const file = path.join(pack, 'lesson.json');
  const data = JSON.parse(await fs.readFile(file));
  const id = data.units[0].id;
  data.units[0].fullCard = { title: 'Demo', point: '<test>', structure: 'A', scene: 'B', usage: 'C', mistakes: ['D'], examples: [{ id, zh: 'Translation' }, { id: 'word-032', zh: 'Also' }] };
  for (const speed of ['normal', 'slow']) await fs.copyFile(path.join(pack, 'audio', id + '-' + speed + '.wav'), path.join(pack, 'audio', 'word-032-' + speed + '.wav'));
  data.units.push({ ...data.units[0], id: 'word-032', ja: '例二', reading: 'れいに', speaker: 'parent',
    fullCard: { title: 'Next：下一句', point: 'P', structure: 'X ＋ Y', scene: 'S', usage: 'U', mistakes: ['M'], examples: [{ id: 'word-032', zh: 'Second' }] } });
  await fs.writeFile(file, JSON.stringify(data));
  const { digest } = await inspect(pack);
  await change('publish', root, 'sample', digest, pack);
  const policy = { mode: 'owner' }, env = { NURSERY_HANDBOOK_ENABLED: 'true', TEXTBOOK_SOURCE_ROOT: root };
  const app = express();
  app.use(createNurseryHandbookRouter(policy, { env }));
  app.get('/lesson-card/sample/:id', (_req, res) => res.send('host'));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening'); t.after(() => new Promise(r => server.close(r)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const course = base + '/handbook/nursery/lessons/sample', entry = base + '/lesson-card/sample/' + id;
  const endpoint = course + '/cards/' + id;
  const html = await fetch(course);
  assert.match(html.headers.get('Content-Security-Policy'), /frame-src 'self'/);
  const lessonHtml = await html.text();
  assert.match(lessonHtml, /data-lesson-card/);
  assert.match(lessonHtml, /保育园日语 \/ 场景与表达 · 第 01 课/);
  assert.match(lessonHtml, /<p class="meta" data-lesson="sample">/);
  assert.match(lessonHtml, /class="speaker-legend"><span class="speaker-tag" data-speaker="teacher">老师说<\/span>听懂就行/);
  // Rows show who speaks and the cue, never the internal item id; the card button is named by the cue.
  assert.match(lessonHtml, /<summary><span class="speaker-tag" data-speaker="parent">你说<\/span>&lt;script&gt;/);
  assert.match(lessonHtml, /<summary>&lt;script&gt;unsafe\(\)&lt;\/script&gt;<span class="unit-seen"><\/span><\/summary>/);
  assert.doesNotMatch(lessonHtml, /表达 word-03|>word-03[12]</);
  assert.match(lessonHtml, /<a class="lesson-card-open" data-lesson-card href="\/lesson-card\/sample\/word-031" aria-label="打开学习卡：&lt;script&gt;unsafe\(\)&lt;\/script&gt;">学习卡<svg/);
  assert.match(lessonHtml, /<p class="meta" data-lesson="sample">2 句<span data-seen-summary hidden><\/span>/);
  assert.doesNotMatch(lessonHtml, /不加入今日学习/);
  assert.match(lessonHtml, /<nav class="lesson-end" aria-label="本课结束"><a href="#top">回到本课开头<\/a><a href="\/handbook\/nursery\/lessons">选另一课<\/a><\/nav>/);
  const response = await fetch(endpoint);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const card = await response.json();
  assert.equal(card.digest, digest);
  assert.match(card.markdown, /&lt;test&gt;/);
  assert.equal(card.audio[id + '-slow'], '/handbook/nursery/lessons/sample/audio/' + digest + '/' + id + '-slow.wav');
  assert.equal(card.slug, 'sample');
  assert.equal(card.lessonLabel, '场景 · 第 01 课');
  assert.deepEqual([card.position, card.total, card.prev, card.next], [1, 2, null, { id: 'word-032', title: 'Next：下一句' }]);
  assert.match(card.markdown, /- \*\*怎么用\*\*: C/);
  // The card's own sentence leads the card; the Markdown lists only the further examples.
  assert.deepEqual(card.lead, { ja: '例', reading: 'れい', zh: 'Translation', normal: id + '-normal', slow: id + '-slow' });
  assert.doesNotMatch(card.markdown, /Translation/);
  assert.match(card.markdown, /## 2\. 更多例句\n- \*\*例句1\*\*: 例二 <span class="lesson-card-audio"><button type="button" class="audio-btn" data-src="word-032-normal"/);
  assert.match(card.markdown, /\n {2}- <span class="lesson-card-zh">Also<\/span>/);
  assert.equal(card.audio['word-032-normal'], '/handbook/nursery/lessons/sample/audio/' + digest + '/word-032-normal.wav');
  assert.equal(card.speaker, null);
  assert.doesNotMatch(card.markdown, /注意事项/);
  const second = await (await fetch(course + '/cards/word-032')).json();
  assert.deepEqual([second.position, second.total, second.prev, second.next], [2, 2, { id, title: 'Demo' }, null]);
  assert.equal(second.speaker, 'parent');
  assert.equal(second.lead.zh, 'Second');
  assert.doesNotMatch(second.markdown, /更多例句/);
  assert.equal((await fetch(course + '/cards/missing')).status, 404);
  assert.equal((await fetch(entry)).status, 200);
  for (const state of ['sandbox', 'disabled']) {
    policy.mode = state === 'sandbox' ? 'sandbox' : 'owner';
    env.NURSERY_HANDBOOK_ENABLED = state === 'disabled' ? 'false' : 'true';
    for (const url of [endpoint, entry]) assert.equal((await fetch(url)).status, 404);
  }
  data.units[0].fullCard.examples.push({ id: 'another-course', zh: 'Not in this lesson' });
  await fs.writeFile(file, JSON.stringify(data));
  await assert.rejects(inspect(pack));
});

test('catalog lists scene and grammar lessons as two separately numbered groups', () => {
  const views = require('../../services/handbooks/lessonViews');
  const lesson = (slug, title) => ({ slug, title, intro: 'Intro ' + slug, units: [{}] });
  const lessons = [lesson('core-30', 'Core'), lesson('grammar-a', 'Grammar A'), lesson('sick-call', 'Sick'), lesson('grammar-b', 'Grammar B')];
  assert.deepEqual(views.groupLessons(lessons).map(g => [g.key, g.lessons.map(l => l.slug)]),
    [['scene', ['core-30', 'sick-call']], ['grammar', ['grammar-a', 'grammar-b']]]);
  assert.equal(views.lessonPlace(lessons, 'sick-call').label, '场景 · 第 02 课');
  assert.equal(views.lessonPlace(lessons, 'grammar-b').label, '语法 · 第 02 课');
  assert.equal(views.lessonPlace(lessons, 'missing'), null);
  const html = views.catalog(lessons);
  assert.match(html, /课程目录 <small>（4 门）<\/small>/);
  assert.match(html, /href="#lessons-scene">场景与表达（2）<\/a><a href="#lessons-grammar">语法（2）<\/a>/);
  const scene = html.indexOf('id="lessons-scene"'), grammar = html.indexOf('id="lessons-grammar"');
  assert.ok(scene > 0 && scene < grammar);
  assert.match(html.slice(grammar), /^[^]*?第 01 课[^]*?Grammar A[^]*?第 02 课[^]*?Grammar B/);
  assert.doesNotMatch(views.catalog([lesson('core-30', 'Core')]), /按类别跳转/);
  const counted = views.catalog(lessons, new Map([['sick-call', 3]]));
  assert.match(counted, /data-course="sick-call" data-total="1"><span class="course-sequence">第 02 课<\/span><span class="course-facts"><span class="course-saved">还想练 3<\/span><span class="course-count">1 句<\/span>/);
  assert.match(html, /<a class="course-resume surface" data-resume hidden href="\/handbook\/nursery\/lessons">/);
  assert.match(html, /id="lessons-grammar" data-group-short="语法"/);
  assert.deepEqual(views.lessonPlace(lessons, 'core-30').next, { slug: 'sick-call', title: 'Sick' });
  assert.equal(views.lessonPlace(lessons, 'sick-call').next, null);
  assert.equal(views.lessonPlace(lessons, 'grammar-b').next, null);
  assert.equal((counted.match(/course-saved/g) || []).length, 1);
});

test('speaker is optional and limited to teacher or parent', () => {
  const { validateLesson } = require('../../services/handbooks/lessonLibrary');
  const audio = { normal: { sha256: 'a'.repeat(64), bytes: 1 }, slow: { sha256: 'b'.repeat(64), bytes: 1 } };
  const pack = speaker => ({ format: 'nursery-lesson/v1', slug: 's', title: 'T', intro: 'I', order: 1,
    units: [{ id: 'u1', kind: '表达', topic: 'x', cue: 'c', ja: 'j', reading: 'r', note: 'n', audio, ...(speaker === undefined ? {} : { speaker }) }] });
  for (const ok of [undefined, 'teacher', 'parent']) assert.doesNotThrow(() => validateLesson(pack(ok)));
  for (const bad of ['kid', '', null, 1]) assert.throws(() => validateLesson(pack(bad)), /Invalid lesson package/);
});

test('page player keeps progress on this device only and plays a lesson through one audio element', () => {
  const { mountNurseryPlayer } = require('../../services/handbooks/nurseryPlayer');
  const source = mountNurseryPlayer.toString();
  assert.match(source, /setItem\(seenKey,/);
  assert.match(source, /setItem\(lastKey,/);
  assert.doesNotMatch(source, /fetch\(|XMLHttpRequest|sendBeacon/);
  // The catalog's "接着学" reads the same device-only record and also sends nothing.
  const catalogScript = require('../../services/handbooks/catalogProgress').withProgress('<main></main>');
  assert.match(catalogScript, /read\(lastKey\)/);
  assert.match(catalogScript, /read\(seenKey\)/);
  assert.doesNotMatch(catalogScript, /fetch\(|XMLHttpRequest|sendBeacon/);
  // One Audio element per run: later sentences reuse it instead of creating new ones outside the tap.
  const sequence = source.slice(source.indexOf("bar.className = 'lesson-sequence'"));
  assert.equal((sequence.slice(0, sequence.indexOf("for (const card of")).match(/new Audio\(\)/g) || []).length, 1);
});

test('full card JSON exposes mark state for inline saving and fails closed when marks throw', async t => {
  const Database = require('better-sqlite3');
  const { createPracticeMarks } = require('../../services/handbooks/practiceMarks');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'nursery-card-mark-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const pack = path.join(tmp, 'pack'), root = path.join(tmp, 'source');
  await fs.mkdir(root);
  await fixture(pack, 'sample', 'Demo', 1);
  const file = path.join(pack, 'lesson.json');
  const data = JSON.parse(await fs.readFile(file));
  const id = data.units[0].id;
  data.units[0].fullCard = { title: 'Demo', point: 'P', structure: 'A', scene: 'B', usage: 'C', mistakes: ['D'], examples: [{ id, zh: 'Translation' }] };
  await fs.writeFile(file, JSON.stringify(data));
  const { digest } = await inspect(pack);
  await change('publish', root, 'sample', digest, pack);

  const db = new Database(path.join(tmp, 'marks.db'));
  t.after(() => db.close());
  db.exec(await fs.readFile(path.join(__dirname, '../../database/migrations/018_nursery_practice_marks.sql'), 'utf8'));
  const store = createPracticeMarks(db);
  let failRead = false;
  const marks = {
    list: () => store.list(),
    forLesson: slug => { if (failRead) throw new Error('disk'); return store.forLesson(slug); },
    save: (...args) => store.save(...args),
    remove: (...args) => store.remove(...args),
  };
  const app = express();
  app.use(createNurseryHandbookRouter({ mode: 'owner' }, { env: { NURSERY_HANDBOOK_ENABLED: 'true', TEXTBOOK_SOURCE_ROOT: root }, marks }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening'); t.after(() => new Promise(r => server.close(r)));
  const base = 'http://127.0.0.1:' + server.address().port + '/handbook/nursery';
  const cardUrl = base + '/lessons/sample/cards/' + id;

  const initial = await (await fetch(cardUrl)).json();
  assert.deepEqual(initial.mark, { url: '/handbook/nursery/saved/sample/' + id, token: '' });

  const saved = await (await fetch(base + '/saved/sample/' + id, { method: 'PUT', headers: { 'X-Nursery-Action': 'practice-mark' } })).json();
  const afterSave = await (await fetch(cardUrl)).json();
  assert.equal(afterSave.mark.token, saved.mark.token);

  await fetch(base + '/saved/sample/' + id, { method: 'DELETE', headers: { 'X-Nursery-Action': 'practice-mark', 'If-Match': '"' + saved.mark.token + '"' } });
  const afterDelete = await (await fetch(cardUrl)).json();
  assert.equal(afterDelete.mark.token, '');

  failRead = true;
  const degraded = await fetch(cardUrl);
  assert.equal(degraded.status, 200);
  assert.equal((await degraded.json()).mark, undefined);

  const fullCardScript = require('../../services/handbooks/fullCard').script;
  assert.match(fullCardScript, /handbook:mark-changed/);
  assert.match(fullCardScript, /dataset\.markToken/);
});

test('life and nursery share a reader but not catalogs, marks or audio URLs', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'handbook-scopes-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const slug of ['sample', 'life-sample']) {
    const dir = path.join(root, slug);
    await fixture(dir, slug, slug, 1);
    const data = JSON.parse(await fs.readFile(path.join(dir, 'lesson.json')));
    const unit = data.units[0];
    unit.fullCard = { title: 'Example', point: 'point', structure: 'pattern', scene: 'scene', usage: 'usage',
      mistakes: ['contrast'], examples: [{ id: unit.id, zh: 'example' }] };
    await fs.writeFile(path.join(dir, 'lesson.json'), JSON.stringify(data));
    await change('publish', root, slug, (await inspect(dir)).digest, dir);
  }
  const env = { NURSERY_HANDBOOK_ENABLED: 'true', TEXTBOOK_SOURCE_ROOT: root };
  const marks = { list: () => ['sample', 'life-sample'].map(slug => ({ slug, id: 'word-031', token: 'fixture' })), forLesson: () => [] };
  for (const [mode, enabled] of [['owner', true], ['sandbox', true], ['owner', false]]) {
    const app = express();
    app.use(createNurseryHandbookRouter({ mode }, { env: { ...env, NURSERY_HANDBOOK_ENABLED: String(enabled) }, marks }));
    const srv = app.listen(0, '127.0.0.1'); await once(srv, 'listening');
    t.after(() => new Promise(r => srv.close(r)));
    const get = path => fetch('http://127.0.0.1:' + srv.address().port + path);
    for (const [scope, slug, foreign] of [['life', 'life-sample', 'sample'], ['nursery', 'sample', 'life-sample']]) {
      const base = '/handbook/' + scope;
      const catalog = await get(base + '/lessons');
      if (mode !== 'owner' || !enabled) {
        assert.equal(catalog.status, 404);
        assert.equal((await get(base + '/lessons/' + slug + '/cards/word-031')).status, 404);
        continue;
      }
      const html = await catalog.text();
      assert.match(html, new RegExp('data-course="' + slug + '"'));
      assert.doesNotMatch(html, new RegExp('data-course="' + foreign + '"'));
      assert.match(html, new RegExp('data-handbook="' + scope + '"'));
      for (const key of ['last', 'seen']) {
        assert.ok(html.includes('data-' + key + '-key="three-lans-' + scope + '-' + key + '-v1"'));
      }
      for (const suffix of ['', '/cards/word-031', '/audio/' + 'a'.repeat(64) + '/word-031-normal.wav'])
        assert.equal((await get(base + '/lessons/' + foreign + suffix)).status, 404);
      const saved = await (await get(base + '/saved')).text();
      assert.ok(saved.includes(base + '/saved/' + slug + '/word-031'));
      assert.ok(!saved.includes('/saved/' + foreign + '/'));
      const card = await (await get(base + '/lessons/' + slug + '/cards/word-031')).json();
      assert.ok(card.mark.url.startsWith(base + '/saved/'));
      const audio = card.audio[card.lead.normal];
      assert.ok(audio.startsWith(base + '/lessons/' + slug + '/audio/'));
      assert.equal((await get(audio)).status, 200);
    }
  }
});

test('lesson quick phrase and optional reference links are validated and escaped', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'life-resource-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fixture(dir, 'life-sample', 'Sample', 1);
  const pack = JSON.parse(await fs.readFile(path.join(dir, 'lesson.json')));
  const { validateLesson } = require('../../services/handbooks/lessonLibrary');
  const { lesson } = require('../../services/handbooks/lessonViews');
  assert.throws(() => validateLesson({ ...pack, quickPhraseId: 'missing' }));
  for (const url of ['http://example.org', 'data:text/plain,test', 'https://user@example.org']) {
    assert.throws(() => validateLesson({ ...pack, resources: [{ label: 'Example', url }] }));
  }
  const data = validateLesson({ ...pack, quickPhraseId: pack.units[0].id,
    resources: [{ label: 'Example <one>', url: 'https://example.org/' }] });
  const html = lesson({ data, digest: 'a'.repeat(64) });
  assert.match(html, /<details open id="item-word-031"/);
  assert.match(html, /rel="noopener noreferrer">Example &lt;one&gt;/);
});

test('parallel cards require exact Japanese surfaces, kanji-only readings and pinned English audio', () => {
  const { validateLesson } = require('../../services/handbooks/lessonLibrary');
  const clip = { bytes: 64, sha256: '0'.repeat(64) };
  const valid = { en: 'I can read.', ruby: [{ base: '読', reading: 'よ' }, 'めます。'] };
  const pack = (parallel, en = clip) => ({ format: 'nursery-lesson/v1', slug: 'example', order: 1,
    title: 'T', intro: 'I', units: [{ id: 'one', kind: '表达', cue: 'C', topic: 'T', note: 'N',
      ja: '読めます。', reading: 'よめます。', parallel, audio: { normal: clip, slow: clip, en } }] });
  assert.doesNotThrow(() => validateLesson(pack(valid)));
  for (const bad of [null, { ...valid, en: '' }, { ...valid, ruby: ['読めます。'] },
    { ...valid, ruby: [{ base: '読め', reading: 'よめ' }, 'ます。'] },
    { ...valid, ruby: [{ base: '読', reading: '<b>' }, 'めます。'] }, { ...valid, ruby: ['Text'] }]) {
    assert.throws(() => validateLesson(pack(bad)));
  }
  assert.throws(() => validateLesson(pack(valid, { ...clip, sha256: 'bad' })));
  assert.throws(() => validateLesson(pack(undefined)));
});

test('saved list exposes direct audio clips, card overlays and cross-lesson saved paging', async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'nursery-saved-play-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'source');
  await fs.mkdir(root);
  const publish = async (slug, title) => {
    const dir = path.join(tmp, slug);
    await fixture(dir, slug, title, 1);
    const file = path.join(dir, 'lesson.json');
    const data = JSON.parse(await fs.readFile(file));
    const id = data.units[0].id;
    data.units[0].fullCard = { title: title + '卡', point: 'P', structure: 'S', scene: 'C', usage: 'U', mistakes: ['M'], examples: [{ id, zh: '译文' }] };
    await fs.writeFile(file, JSON.stringify(data));
    const { digest } = await inspect(dir);
    await change('publish', root, slug, digest, dir);
    return { digest, id };
  };
  const first = await publish('lesson-a', '第一课');
  const second = await publish('lesson-b', '第二课');
  const marks = {
    list: () => [
      { slug: 'lesson-b', id: second.id, token: 'tok-b' },
      { slug: 'lesson-a', id: first.id, token: 'tok-a' },
    ],
    forLesson: slug => (slug === 'lesson-b' ? [{ slug, id: second.id, token: 'tok-b' }] : [{ slug, id: first.id, token: 'tok-a' }]),
  };
  const app = express();
  app.use(createNurseryHandbookRouter({ mode: 'owner' }, { env: { NURSERY_HANDBOOK_ENABLED: 'true', TEXTBOOK_SOURCE_ROOT: root }, marks }));
  const srv = app.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(() => new Promise(r => srv.close(r)));
  const base = 'http://127.0.0.1:' + srv.address().port + '/handbook/nursery';

  const savedRes = await fetch(base + '/saved');
  assert.equal(savedRes.status, 200);
  const cspHeader = savedRes.headers.get('Content-Security-Policy');
  assert.match(cspHeader, /frame-src 'self'/);
  assert.match(cspHeader, /media-src 'self'/);
  const savedHtml = await savedRes.text();
  assert.match(savedHtml, new RegExp('data-clip="/handbook/nursery/lessons/lesson-b/audio/' + second.digest + '/' + second.id + '"'));
  assert.match(savedHtml, /data-lesson-card href="\/lesson-card\/lesson-b\/word-031\?from=saved"/);
  assert.match(savedHtml, /data-lesson-card href="\/lesson-card\/lesson-a\/word-031\?from=saved"/);

  const cardFirst = await (await fetch(base + '/lessons/lesson-b/cards/' + second.id + '?from=saved')).json();
  assert.equal(cardFirst.fromSaved, true);
  assert.equal(cardFirst.position, 1);
  assert.equal(cardFirst.total, 2);
  assert.equal(cardFirst.prev, null);
  assert.deepEqual(cardFirst.next, { slug: 'lesson-a', id: first.id, title: '第一课卡' });

  const cardSecond = await (await fetch(base + '/lessons/lesson-a/cards/' + first.id + '?from=saved')).json();
  assert.equal(cardSecond.fromSaved, true);
  assert.equal(cardSecond.position, 2);
  assert.equal(cardSecond.total, 2);
  assert.deepEqual(cardSecond.prev, { slug: 'lesson-b', id: second.id, title: '第二课卡' });
  assert.equal(cardSecond.next, null);
});

test('card positions read only numbering peers, reuse only verified metadata and track active revisions', async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'handbook-card-place-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'source');
  await fs.mkdir(root);
  async function publish(slug, order, title = slug) {
    const dir = path.join(tmp, slug);
    await fixture(dir, slug, title, order);
    const file = path.join(dir, 'lesson.json');
    const data = JSON.parse(await fs.readFile(file));
    data.units[0].fullCard = { title, point: 'P', structure: 'S', scene: 'B', usage: 'U', mistakes: ['M'], examples: [{ id: data.units[0].id, zh: 'Z' }] };
    await fs.writeFile(file, JSON.stringify(data));
    const { digest } = await inspect(dir);
    await change('publish', root, slug, digest, dir);
    return digest;
  }

  const current = 'sample';
  const peer = 'alpha';
  await publish(current, 2);
  const original = await publish(peer, 2);
  await publish('grammar-a', 1);
  await publish('life-cross', 1);
  const app = express();
  app.use(createNurseryHandbookRouter({ mode: 'owner' }, { env: { TEXTBOOK_SOURCE_ROOT: root } }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/handbook/nursery/lessons/sample';
  const card = () => fetch(base + '/cards/word-031');
  async function label(n) {
    const res = await card();
    assert.equal(res.status, 200);
    assert.equal((await res.json()).lessonLabel, '场景 · 第 ' + String(n).padStart(2, '0') + ' 课');
  }

  const reads = [];
  const readFile = fs.readFile;
  t.mock.method(fs, 'readFile', (...args) => {
    if (typeof args[0] === 'string' && args[0].endsWith('/lesson.json') && args[0].includes('/releases/')) {
      reads.push(args[0].split('/releases/')[1].split('/')[0]);
    }
    return readFile(...args);
  });
  await label(2); // Equal order: alpha precedes sample.
  assert.deepEqual(reads.sort(), [peer, current]);
  reads.length = 0;
  await label(2);
  assert.deepEqual(reads, [current]);

  const revised = await publish(peer, 3, 'New next lesson');
  await label(1);
  assert.match(await (await fetch(base)).text(), /下一课：New next lesson/);
  await change('activate', root, peer, original);
  await label(2);
  await change('withdraw', root, peer, original);
  await label(1);
  await change('activate', root, peer, revised);
  await label(1);
  await change('activate', root, peer, original);
  const file = path.join(root, 'personal-handbooks/nursery/library-v1/releases', peer, original, 'lesson.json');
  const bytes = await fs.readFile(file);
  await fs.writeFile(file, Buffer.alloc(bytes.length, 32));
  await label(1);
  await fs.writeFile(file, bytes);
  await label(2);

  const added = await publish('before', 1);
  await label(3);
  await change('withdraw', root, 'before', added);
  await label(2);
});

test('catalog search scopes to its collection, matches across languages and keeps strict CSP', async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'nursery-search-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'source');
  await fs.mkdir(root);
  const publish = async (slug, title, cue, ja, en) => {
    const dir = path.join(tmp, slug);
    await fixture(dir, slug, title, 1);
    const file = path.join(dir, 'lesson.json');
    const data = JSON.parse(await fs.readFile(file));
    const u = data.units[0];
    u.cue = cue;
    u.ja = ja;
    u.reading = 'てすと';
    if (en) {
      u.parallel = { en, ruby: [ja] };
      await fs.copyFile(path.join(dir, 'audio', u.id + '-normal.wav'), path.join(dir, 'audio', u.id + '-en.wav'));
      u.audio.en = { ...u.audio.normal };
    }
    u.fullCard = { title: title + '卡', point: cue, structure: 'A', scene: 'S', usage: 'U', mistakes: ['M'], examples: [{ id: u.id, zh: cue }] };
    await fs.writeFile(file, JSON.stringify(data));
    const { digest } = await inspect(dir);
    await change('publish', root, slug, digest, dir);
  };
  await publish('sick-demo', '请假演示', '发烧请假', 'ねつがあります', 'I have a fever.');
  await publish('life-hair', '理发演示', '刘海剪短', 'まえがみをきる', 'Trim the bangs.');

  const app = express();
  app.use(createNurseryHandbookRouter({ mode: 'owner' }, { env: { NURSERY_HANDBOOK_ENABLED: 'true', TEXTBOOK_SOURCE_ROOT: root } }));
  const srv = app.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(() => new Promise(r => srv.close(r)));
  const origin = 'http://127.0.0.1:' + srv.address().port;

  const catalogRes = await fetch(origin + '/handbook/nursery/lessons');
  assert.doesNotMatch(catalogRes.headers.get('Content-Security-Policy'), /unsafe-inline|connect-src/);
  const catalogHtml = await catalogRes.text();
  assert.match(catalogHtml, /id="catalog-search-index"/);
  assert.match(catalogHtml, /发烧请假/);
  assert.doesNotMatch(catalogHtml, /刘海剪短/);

  const zhHit = await (await fetch(origin + '/handbook/nursery/search?q=' + encodeURIComponent('发烧'))).json();
  assert.equal(zhHit.total, 1);
  assert.equal(zhHit.results[0].slug, 'sick-demo');
  assert.equal(zhHit.results[0].cardUrl, '/lesson-card/sick-demo/word-031');

  const enHit = await (await fetch(origin + '/handbook/life/search?q=bangs')).json();
  assert.equal(enHit.total, 1);
  assert.equal(enHit.results[0].slug, 'life-hair');

  // Cross-collection isolation: nursery search must not return life-hair.
  const cross = await (await fetch(origin + '/handbook/nursery/search?q=bangs')).json();
  assert.equal(cross.total, 0);
});

test('saved practice shares the handbook gate and exposes only the selected collection and practice fields', async t => {
  const Database = require('better-sqlite3');
  const { createPracticeMarks } = require('../../services/handbooks/practiceMarks');
  const { createSavedPracticeSource } = require('../../services/handbooks/savedPracticeSource');
  const { createSentencePracticeRouter } = require('../../routes/sentencePractice');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'practice-packs-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'source');
  await fs.mkdir(root);
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(await fs.readFile(path.join(__dirname, '../../database/schema.sql'), 'utf8'));
  const marks = createPracticeMarks(db);
  for (const [i, slug] of ['grammar-basic', 'life-demo'].entries()) {
    const dir = path.join(tmp, slug);
    await fixture(dir, slug, 'Course ' + i, i + 1);
    const file = path.join(dir, 'lesson.json');
    const data = JSON.parse(await fs.readFile(file, 'utf8'));
    data.units[0].cue = '例子' + i;
    await fs.writeFile(file, JSON.stringify(data));
    await change('publish', root, slug, (await inspect(dir)).digest, dir);
    await marks.save(slug, 'word-031');
  }
  let reads = 0;
  const policy = { mode: 'owner' };
  const env = { TEXTBOOK_SOURCE_ROOT: root, NURSERY_HANDBOOK_ENABLED: 'true' };
  const savedSource = createSavedPracticeSource(policy, {
    env, marks: { list: () => { reads++; return marks.list(); } },
  });
  assert.deepEqual(await savedSource.list('life'), [{
    scope: 'life', courseTitle: 'Course 1', topic: 'Sample', sentences: [{ cue: '例子1', ja: '例', en: undefined }],
  }]);
  const app = express();
  app.locals.workspacePolicy = policy;
  app.use(express.json());
  app.use(createNurseryHandbookRouter(policy, { env, marks }));
  app.use(createSentencePracticeRouter({ db, savedSource }));
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ code: err.code }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const api = base + '/api/sentence-practice';
  const summary = (scope = '') => fetch(api + '/saved-summary' + (scope ? '?scope=' + scope : ''));
  const issue = scope => fetch(api + '/prompts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ language: 'ja', source: 'saved', scope }),
  });
  const active = { enabled: true, total: 2, ja: 2, en: 0, byScope: { nursery: 1, life: 1 } };
  assert.deepEqual((await (await summary()).json()).saved, active);
  assert.equal((await (await issue('nursery')).json()).prompt.cue, '例子0');
  assert.equal((await (await issue('life')).json()).prompt.cue, '例子1');
  assert.equal((await issue('other')).status, 400);
  assert.equal((await summary('other')).status, 400);
  assert.deepEqual((await (await summary('life')).json()).saved, {
    enabled: true, total: 1, ja: 1, en: 0, byScope: { nursery: 0, life: 1 },
  });
  const priorReads = reads;
  env.NURSERY_HANDBOOK_ENABLED = 'false';
  for (const name of ['life', 'nursery']) {
    assert.equal((await fetch(base + '/handbook/' + name + '/lessons')).status, 404);
  }
  assert.deepEqual((await (await summary()).json()).saved, {
    enabled: false, total: 0, ja: 0, en: 0, byScope: { nursery: 0, life: 0 },
  });
  const blocked = await issue('all');
  assert.equal(blocked.status, 404);
  assert.equal((await blocked.json()).code, 'PRACTICE_SAVED_DISABLED');
  assert.deepEqual(await savedSource.list('all'), []);
  env.NURSERY_HANDBOOK_ENABLED = 'true';
  policy.mode = 'sandbox';
  assert.equal((await summary()).status, 403);
  assert.equal((await issue('life')).status, 403);
  assert.deepEqual(await savedSource.list('all'), []);
  assert.equal(reads, priorReads);
  policy.mode = 'owner';
  assert.deepEqual((await (await summary()).json()).saved, active);
});
