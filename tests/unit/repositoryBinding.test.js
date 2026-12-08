'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { bindRepository } = require('../../services/storage/repositoryBinding');

function fakeDbService() {
  const calls = [];
  return {
    calls,
    db: { name: 'first' },
    withBusyRetry(operation) {
      calls.push('retry');
      return operation();
    },
  };
}

test('reads run without the busy retry and writes run inside it', () => {
  const dbService = fakeDbService();
  const store = bindRepository(dbService, {
    reads: { find: (db, id) => `${db.name}:find:${id}` },
    writes: { save: (db, id, value) => `${db.name}:save:${id}=${value}` },
  });

  assert.equal(store.find(7), 'first:find:7');
  assert.deepEqual(dbService.calls, []);
  assert.equal(store.save(7, 'x'), 'first:save:7=x');
  assert.deepEqual(dbService.calls, ['retry']);
});

test('the connection is looked up on every call', () => {
  const dbService = fakeDbService();
  const store = bindRepository(dbService, { reads: { which: (db) => db.name } });
  dbService.db = { name: 'second' };
  assert.equal(store.which(), 'second');
});

test('a name bound as both a read and a write is refused', () => {
  assert.throws(
    () => bindRepository(fakeDbService(), { reads: { same: () => 1 }, writes: { same: () => 2 } }),
    /both a read and a write/u
  );
});

test('the bound store cannot be changed', () => {
  const store = bindRepository(fakeDbService(), { reads: { find: () => 1 } });
  assert.ok(Object.isFrozen(store));
});
