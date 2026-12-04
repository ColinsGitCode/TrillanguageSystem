'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { envFlag, parseFlag } = require('../../lib/envFlag');

test('one on/off spelling for every environment switch', () => {
  for (const value of ['1', 'true', 'TRUE', ' yes ', 'On']) assert.equal(parseFlag(value, false), true, value);
  for (const value of ['0', 'false', 'No', ' off ']) assert.equal(parseFlag(value, true), false, value);
  for (const value of [undefined, null, '', '  ', 'enabled', '2']) {
    assert.equal(parseFlag(value, false), false, String(value));
    assert.equal(parseFlag(value, true), true, String(value));
  }
  assert.equal(envFlag('FEATURE_X', false, { FEATURE_X: 'on' }), true);
  assert.equal(envFlag('FEATURE_X', true, {}), true);
});
