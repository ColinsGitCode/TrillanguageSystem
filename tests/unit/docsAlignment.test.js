'use strict';

// Docs/Architecture/Current_Architecture.md, .env.example and the Compose files describe the running system. These checks fail
// when code changes and the description does not, so the drift is fixed in the same commit.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '../..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const ARCHITECTURE = 'Docs/Architecture/Current_Architecture.md';

function sourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(file, out);
    else if (/\.(?:c|m)?js$/u.test(entry.name)) out.push(file);
  }
  return out;
}

// Environment names the server process reads, in every form the code uses.
function runtimeEnvNames() {
  const files = ['server.js', 'server.mjs', 'sandbox-gateway.mjs',
    ...sourceFiles('lib'), ...sourceFiles('routes'), ...sourceFiles('services')];
  const pattern = /process\.env\.([A-Z][A-Z0-9_]+)|process\.env\[['"]([A-Z][A-Z0-9_]+)['"]\]|envFlag\(['"]([A-Z][A-Z0-9_]+)['"]|\benv\.([A-Z][A-Z0-9_]+)/gu;
  const names = new Set();
  for (const file of files) {
    for (const match of read(file).matchAll(pattern)) names.add(match.slice(1).find(Boolean));
  }
  return names;
}

// Literal `- NAME=value` entries of one Compose service block.
function serviceEnvironment(file, service) {
  const lines = read(file).split('\n');
  const start = lines.findIndex((line) => line === `  ${service}:`);
  assert.ok(start >= 0, `${file} has no ${service} service`);
  let end = lines.findIndex((line, index) => index > start && /^ {2}[a-z][a-z0-9_-]*:\s*$/u.test(line));
  if (end < 0) end = lines.length;
  return lines.slice(start, end).map((line) => /^\s+- ([A-Z][A-Z0-9_]+)=/u.exec(line)?.[1]).filter(Boolean);
}

test('the architecture document names every route module, and every route module it names exists', () => {
  const doc = read(ARCHITECTURE);
  const modules = fs.readdirSync(path.join(root, 'routes')).filter((name) => name.endsWith('.js'));
  assert.deepEqual(modules.filter((name) => !doc.includes(`routes/${name}`)), [], 'route modules missing from the architecture document');
  const named = [...new Set([...doc.matchAll(/routes\/([A-Za-z0-9_]+\.js)/gu)].map((match) => match[1]))];
  assert.deepEqual(named.filter((name) => !fs.existsSync(path.join(root, 'routes', name))), [], 'the architecture document names missing route modules');
});

test('the architecture document table list matches database/schema.sql', () => {
  const schema = new Set([...read('database/schema.sql').matchAll(
    /CREATE (?:VIRTUAL )?TABLE (?:IF NOT EXISTS )?([a-z0-9_]+)/gu
  )].map((match) => match[1]));
  const line = read(ARCHITECTURE).split('\n').find((text) => text.startsWith('Current tables:'));
  assert.ok(line, 'the architecture document has no "Current tables:" line');
  const documented = new Set(line.slice('Current tables:'.length).split(';')
    .flatMap((item) => [...item.matchAll(/`?\b([a-z][a-z0-9]*_[a-z0-9_]+|generations|study_items)\b`?/gu)].map((match) => match[1])));
  assert.deepEqual([...schema].filter((name) => !documented.has(name)).sort(), [], 'tables missing from the architecture document');
  assert.deepEqual([...documented].filter((name) => !schema.has(name)).sort(), [], 'the architecture document lists tables schema.sql does not create');
});

test('migrations are numbered 001..N without gaps or duplicates', () => {
  const numbers = fs.readdirSync(path.join(root, 'database/migrations'))
    .filter((name) => name.endsWith('.sql'))
    .map((name) => Number(/^(\d{3})_[a-z0-9_]+\.sql$/u.exec(name)?.[1]));
  assert.ok(numbers.every(Number.isInteger), 'migration names must be NNN_snake_case.sql');
  assert.deepEqual(numbers.sort((a, b) => a - b), numbers.map((_, index) => index + 1));
});

// Set by the platform or the test runner, never by an operator in .env.
const UNDOCUMENTED_ENV = new Map([
  ['E2E_TEST_MODE', 'test runner only'],
  ['TZ', 'operating system'],
  ['SANDBOX_EXPIRES_AT_UTC', 'set by the sandbox gateway for each child'],
  ['SANDBOX_RESET_SUPPORTED', 'set by the sandbox gateway for each child'],
]);

test('every setting the server reads is described in .env.example', () => {
  const example = read('.env.example');
  const missing = [...runtimeEnvNames()]
    .filter((name) => !UNDOCUMENTED_ENV.has(name) && !new RegExp(`\\b${name}\\b`, 'u').test(example));
  assert.deepEqual(missing.sort(), []);
});

test('the server containers and .env.example set only settings something reads', () => {
  const runtime = runtimeEnvNames();
  for (const [file, service] of [['docker-compose.yml', 'viewer'], ['docker-compose.public.yml', 'sandbox-gateway']]) {
    assert.deepEqual(serviceEnvironment(file, service).filter((name) => !runtime.has(name)), [], `${file} ${service}`);
  }
  // A value in .env.example is read by the server, substituted into a Compose file, or used by a script.
  const compose = read('docker-compose.yml') + read('docker-compose.public.yml');
  const scripts = sourceFiles('scripts').map(read).join('\n');
  const unused = [...read('.env.example').matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gmu)].map((match) => match[1])
    .filter((name) => !runtime.has(name) && !compose.includes('${' + name) && !scripts.includes(name));
  assert.deepEqual([...new Set(unused)].sort(), []);
});
