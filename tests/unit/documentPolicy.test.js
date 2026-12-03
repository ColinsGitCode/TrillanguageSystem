'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.resolve(__dirname, '../../app/lib/document-policy.mjs')).href);

function directives(policy) {
  return Object.fromEntries(policy.split('; ').map((entry) => {
    const [name, ...values] = entry.split(' ');
    return [name, values];
  }));
}

test('page policy runs only same-origin and nonce-stamped scripts', async () => {
  const { documentPolicy } = await load();
  const policy = directives(documentPolicy('AAAAAAAAAAAAAAAAAAAAAA=='));
  assert.deepEqual(policy['script-src'], ["'self'", "'nonce-AAAAAAAAAAAAAAAAAAAAAA=='"]);
  assert.equal(policy['script-src'].includes("'unsafe-inline'"), false);
  assert.equal(policy['script-src'].includes("'unsafe-eval'"), false);
  assert.deepEqual(policy['object-src'], ["'none'"]);
  assert.deepEqual(policy['base-uri'], ["'self'"]);
  // The nursery handbook frames /lesson-card/... from the same origin.
  assert.deepEqual(policy['frame-ancestors'], ["'self'"]);
  // Card audio plays from Blob URLs; requests stay on this origin.
  assert.deepEqual(policy['media-src'], ["'self'", 'blob:']);
  assert.deepEqual(policy['connect-src'], ["'self'"]);
});

test('development policy allows only the hot-reload socket on top', async () => {
  const { documentPolicy } = await load();
  const production = directives(documentPolicy('AAAAAAAAAAAAAAAAAAAAAA=='));
  const development = directives(documentPolicy('AAAAAAAAAAAAAAAAAAAAAA==', { development: true }));
  assert.deepEqual(development['connect-src'], ["'self'", 'ws:', 'wss:']);
  assert.deepEqual({ ...development, 'connect-src': null }, { ...production, 'connect-src': null });
});

test('page policy refuses a nonce that could break out of the header', async () => {
  const { documentPolicy } = await load();
  for (const nonce of ['', 'short', "AAAAAAAAAAAAAAAA'; script-src *", undefined]) {
    assert.throws(() => documentPolicy(nonce), /base64 nonce/);
  }
});
