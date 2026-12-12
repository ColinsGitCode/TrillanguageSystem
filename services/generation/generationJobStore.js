'use strict';

const jobs = require('../storage/db/generationJobs');
const textbooks = require('../storage/db/textbooks');
const { bindRepository } = require('../storage/repositoryBinding');

// Data access for the persistent generation queue and its audit events. A job that
// builds a textbook selection card also moves its derivation's status, so the store
// binds that one textbook write; it reads the job and touches only that derivation.
function createGenerationJobStore({ dbService }) {
  return bindRepository(dbService, {
    reads: {
      getById: jobs.getById,
      getNextQueuedRetryTs: jobs.getNextQueuedRetryTs,
      getSummary: jobs.getSummary,
      hasActiveDuplicate: jobs.hasActiveDuplicate,
      list: jobs.list,
      listEvents: jobs.listEvents,
    },
    writes: {
      appendEvent: jobs.appendEvent,
      cancel: jobs.cancel,
      clearCompleted: jobs.clearCompleted,
      create: jobs.create,
      commitResult: jobs.commitResult,
      recoverStaleRunning: jobs.recoverStaleRunning,
      retry: jobs.retry,
      syncLinkedTextbookDerivation: textbooks.syncDerivationJobStatus,
      takeNextQueued: jobs.takeNextQueued,
      update: jobs.update,
    },
  });
}

module.exports = { createGenerationJobStore };
