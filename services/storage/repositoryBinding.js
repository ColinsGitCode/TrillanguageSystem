'use strict';

// Binds the pure SQL functions of a services/storage/db module to the shared connection, so a
// feature can own its data access without growing the databaseService facade. Reads run as they
// are; writes run inside the facade's bounded SQLITE_BUSY retry. The connection is looked up on
// every call, exactly as the facade methods did.
function bindRepository(dbService, { reads = {}, writes = {} } = {}) {
  const bound = {};
  for (const [name, fn] of Object.entries(reads)) {
    bound[name] = (...args) => fn(dbService.db, ...args);
  }
  for (const [name, fn] of Object.entries(writes)) {
    if (Object.hasOwn(bound, name)) throw new Error(`${name} is bound as both a read and a write`);
    bound[name] = (...args) => dbService.withBusyRetry(() => fn(dbService.db, ...args));
  }
  return Object.freeze(bound);
}

module.exports = { bindRepository };
