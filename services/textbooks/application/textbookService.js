'use strict';

// Application entry point for the textbook domain: its reads, and the workflow
// rules that decide, reject or write across tables, on databaseService's SQLite
// connection and busy-retry policy.

const { DEFAULT_DEEPSEEK_MODEL } = require('../../../lib/serverConfig');
const textbooks = require('../../storage/db/textbooks');
const operations = require('../../storage/db/textbookOperations');
const revisions = require('../../storage/db/textbookWorkflow');
const derivationCommands = require('./derivationCommands');
const operationCommands = require('./operationCommands');
const reviewCommands = require('./reviewCommands');
const trackCommands = require('./trackCommands');

class TextbookService {
  // generationJobs is the generation job service; only startDerivation needs it,
  // and it is injected so this module does not depend on the generation domain.
  constructor({ dbService, generationJobs = null }) {
    this.dbService = dbService;
    this.generationJobs = generationJobs;
  }

  get db() {
    return this.dbService.db;
  }

  write(operation) {
    return this.dbService.withBusyRetry(operation);
  }

  // ---- Reads ----

  listCourses(includeTracks = false) {
    return textbooks.listCourses(this.db, includeTracks);
  }

  getCourse(courseId) {
    return textbooks.getCourse(this.db, courseId);
  }

  getTrack(trackId) {
    return textbooks.getTrack(this.db, trackId);
  }

  getReviewSummary(revisionId) {
    return revisions.reviewSummary(this.db, revisionId);
  }

  listPendingReviews(limit = 10) {
    return revisions.listPendingTrackReviews(this.db, limit);
  }

  getExpression(expressionId) {
    return revisions.getCurrentExpression(this.db, expressionId);
  }

  searchExpressions(query, limit) {
    return textbooks.searchExpressions(this.db, query, limit);
  }

  getAsset(assetId) {
    return textbooks.getAsset(this.db, assetId);
  }

  listAudioFiles(generationId) {
    return textbooks.listTextbookAudio(this.db, generationId);
  }

  getAudioFile(audioFileId) {
    return textbooks.getTextbookAudioFile(this.db, audioFileId);
  }

  getOperation(operationId) {
    return operations.getOperation(this.db, operationId);
  }

  getOperationByIdempotencyKey(idempotencyKey) {
    return operations.getOperationByIdempotencyKey(this.db, idempotencyKey);
  }

  listOperationEvents(operationId) {
    return operations.listEvents(this.db, operationId);
  }

  isOperationCancellationRequested(operationId) {
    return operations.isCancellationRequested(this.db, operationId);
  }

  listQueuedOperationIds() {
    return operations.listQueued(this.db);
  }

  listRecentOperations(limit = 30) {
    return operations.listRecent(this.db, limit);
  }

  // ---- Official media ----

  markAssetAvailability(assetId, availability) {
    return this.write(() => textbooks.markAssetAvailability(this.db, assetId, availability));
  }

  // ---- Track lifecycle ----

  importDraft(payload) {
    return trackCommands.importDraft(this.db, payload);
  }

  verifyRevision(revisionId, payload = {}) {
    return trackCommands.verifyRevision(this.db, revisionId, payload);
  }

  previewPublish(trackId) {
    return trackCommands.previewPublish(this.db, trackId);
  }

  publishTrack(trackId, payload = {}) {
    return this.write(() => trackCommands.publishTrack(this.db, trackId, payload));
  }

  upsertAudioFiles(generationId, rows = []) {
    return this.write(() => trackCommands.upsertAudioFiles(this.db, generationId, rows));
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

  // ---- Selection derivations ----

  previewDerivation(expressionId, payload = {}) {
    return derivationCommands.previewDerivation(this.db, expressionId, payload);
  }

  createDerivation(expressionId, payload = {}) {
    return this.write(() => derivationCommands.createDerivation(this.db, expressionId, payload));
  }

  attachDerivationJob(derivationId, jobId) {
    return this.write(() => derivationCommands.attachDerivationJob(this.db, derivationId, jobId));
  }

  // Records the derivation and makes sure exactly one generation job builds its
  // card: a running or completed job is reused, a failed job is repaired and
  // retried, otherwise a new job is queued and linked.
  startDerivation(expressionId, payload = {}, { createdByClient } = {}) {
    const jobs = this.generationJobs;
    const created = this.createDerivation(expressionId, payload);
    const { request, expression, derivation } = created;
    const targetFolder = derivationCommands.textbookDerivationFolder(expression);
    if (derivation.target_job_id && ['running', 'completed'].includes(derivation.status)) {
      const existingJob = this.dbService.getGenerationJobById(derivation.target_job_id);
      if (existingJob) {
        return { derivation, job: existingJob, reused: true, summary: jobs.getSummary() };
      }
    }
    if (derivation.target_job_id && derivation.status === 'pending') {
      const existingJob = this.dbService.getGenerationJobById(derivation.target_job_id);
      if (existingJob?.status === 'failed') {
        const repairedJob = this.dbService.updateGenerationJob(existingJob.id, {
          targetFolder,
          requestPayload: {
            ...(existingJob.requestPayload || {}),
            target_folder: targetFolder,
          },
        });
        const retried = jobs.retryJob(repairedJob.id);
        if (retried) {
          const linked = this.attachDerivationJob(derivation.id, retried.id);
          return {
            derivation: linked,
            job: retried,
            retried: true,
            summary: jobs.getSummary(),
          };
        }
      }
    }
    const job = jobs.enqueue({
      jobType: request.targetCardType,
      phraseRaw: request.targetPhrase,
      phraseNormalized: request.targetPhrase,
      sourceMode: 'textbook_selection',
      targetFolder,
      duplicatePolicy: 'create-version',
      provider: 'deepseek',
      llmModel: DEFAULT_DEEPSEEK_MODEL,
      sourceContext: {
        source: 'textbook_derivation',
        derivationId: Number(derivation.id),
        expressionId: request.expressionId,
        sourceExpressionRevisionId: request.sourceExpressionRevisionId,
        courseKey: expression.course_key,
        trackId: Number(expression.track_id),
        trackNumber: Number(expression.track_number),
        expressionKey: expression.expression_key,
        selectionLanguage: request.selectionLanguage,
        selectionHash: request.selectionHash,
      },
      createdByClient,
      requestPayload: {
        phrase: request.targetPhrase,
        llm_provider: 'deepseek',
        llm_model: DEFAULT_DEEPSEEK_MODEL,
        card_type: request.targetCardType,
        source_mode: 'textbook_selection',
        target_folder: targetFolder,
        duplicate_policy: 'create-version',
        source_context: {
          source: 'textbook_derivation',
          derivation_id: Number(derivation.id),
        },
      },
    });
    const linked = this.attachDerivationJob(derivation.id, job.id);
    return { derivation: linked, job, summary: jobs.getSummary() };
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
