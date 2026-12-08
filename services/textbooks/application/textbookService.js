'use strict';

// Application entry point for the textbook workflow rules. Plain reads stay on
// databaseService; everything that decides, rejects or writes across tables
// goes through here, on the same SQLite connection and busy-retry policy.

const operationCommands = require('./operationCommands');
const reviewCommands = require('./reviewCommands');

class TextbookService {
  constructor({ dbService }) {
    this.dbService = dbService;
  }

  get db() {
    return this.dbService.db;
  }

  write(operation) {
    return this.dbService.withBusyRetry(operation);
  }

  // ---- Review and copy-on-write editing ----

  getRevision(revisionId) {
    return reviewCommands.getRevision(this.db, revisionId);
  }

  updateReviewState(revisionId, expressionId, payload = {}) {
    return this.write(() => reviewCommands.updateReviewState(this.db, revisionId, expressionId, payload));
  }

  updateReviewStates(revisionId, payload = {}) {
    return this.write(() => reviewCommands.updateReviewStates(this.db, revisionId, payload));
  }

  copyRevision(revisionId, payload = {}) {
    return this.write(() => reviewCommands.copyOnWriteRevision(this.db, revisionId, payload));
  }

  // ---- Background operations ----

  createOperation(trackId, payload = {}) {
    return this.write(() => operationCommands.createOperation(this.db, trackId, payload));
  }

  claimOperation(operationId) {
    return this.write(() => operationCommands.claimOperation(this.db, operationId));
  }

  updateOperationStep(operationId, step, status, options = {}) {
    return this.write(() => operationCommands.updateStep(this.db, operationId, step, status, options));
  }

  finishOperation(operationId, status, options = {}) {
    return this.write(() => operationCommands.finishOperation(this.db, operationId, status, options));
  }

  retryOperation(operationId) {
    return this.write(() => operationCommands.retryOperation(this.db, operationId));
  }

  requestOperationCancellation(operationId) {
    return this.write(() => operationCommands.requestCancellation(this.db, operationId));
  }

  recoverOperations() {
    return this.write(() => operationCommands.recoverStale(this.db));
  }
}

module.exports = {
  TextbookService,
};
