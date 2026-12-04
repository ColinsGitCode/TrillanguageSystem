/**
 * 数据库服务 - 基于SQLite的持久化存储
 *
 * 功能：
 * - 存储所有生成记录和可观测性数据
 * - 提供历史记录查询接口
 * - 支持全文搜索
 * - 生成统计报表
 */

const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const log = require('../../lib/logger').child({ module: 'svc/database' });
const generationJobsDomain = require('./db/generationJobs');
const generationsDomain = require('./db/generations');
const testResetDomain = require('./db/testReset');
const cardTagsDomain = require('./db/cardTags');
const textbooksDomain = require('./db/textbooks');
const textbookWorkflowDomain = require('./db/textbookWorkflow');
const textbookOperationsDomain = require('./db/textbookOperations');
const annotationsDomain = require('./db/annotations');
const manualTagsDomain = require('./db/manualTags');
const cardEngagementDomain = require('./db/cardEngagement');
const pronunciationDomain = require('./db/pronunciation');
const localGlossaryDomain = require('./db/localGlossary');
const localDictionaryDomain = require('./db/localDictionary');
const localGlossaryFeedbackDomain = require('./db/localGlossaryFeedback');
const languageMetadataDomain = require('./db/languageMetadata');
const { readCatalog } = require('../localGlossary/localDictionaryCatalog');
const migrationRunner = require('./db/migrationRunner');
const kgSourceSyncJobsDomain = require('./db/kgSourceSyncJobs');
const legacySchema = require('./db/legacySchema');
const statisticsDomain = require('./db/statistics');
const { runWithSqliteBusyRetry } = require('./sqliteBusyRetry');
const { normalizeTagValue } = require('../dataPreparation/rules');
const {
  SQLITE_BUSY_TIMEOUT_MS,
  SQLITE_BUSY_RETRY_MAX,
  SQLITE_BUSY_RETRY_BASE_MS,
} = require('../../lib/serverConfig');

const DEFAULT_DB_PATH = process.env.DB_PATH || './data/trilingual_records.db';

class DatabaseService {
  constructor(dbPath = DEFAULT_DB_PATH) {
    // 确保data目录存在
    const dataDir = path.dirname(dbPath);
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }

    // Route every SQL through the logger at debug level — silent by default,
    // visible with LOG_LEVEL=debug. Stops schema init from flooding stdout.
    this.db = new Database(dbPath, {
      timeout: SQLITE_BUSY_TIMEOUT_MS,
      verbose: (sql) => log.debug({ sql }, 'sqlite'),
    });

    // 性能优化
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.pragma(`busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);

    this.initializeTables();

    log.info({ dbPath }, 'database initialized');
  }

  /**
   * 初始化数据库表
   */
  initializeTables() {
    const schemaPath = path.join(__dirname, '../../database/schema.sql');

    if (!fs.existsSync(schemaPath)) {
      log.warn({ schemaPath }, 'schema file not found');
      return;
    }

    const preexistingTables = this.db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table'"
    ).all().map((row) => row.name);
    const schema = fs.readFileSync(schemaPath, 'utf-8');
    this.db.exec(schema);
    this.dropDeprecatedTables();
    this.ensureSchemaMigrations();
    this.migrationResult = migrationRunner.runMigrations(this.db, { preexistingTables });
    this.seedLocalDictionary();

    log.info('database tables initialized');
  }

  dropDeprecatedTables() {
    legacySchema.dropDeprecatedTables(this.db);
  }

  ensureSchemaMigrations() {
    legacySchema.ensureLegacyColumns(this.db);
  }

  // ========== 写入操作 ==========

  /**
   * 插入生成记录（事务）
   * @param {Object} data - 包含 generation, observability, audioFiles
   * @returns {number} generationId
   */
  insertGeneration(data) {
    return this.withBusyRetry(() => generationsDomain.insertGeneration(this.db, data));
  }

  insertError(errorData) {
    return this.withBusyRetry(() => generationsDomain.insertError(this.db, errorData));
  }

  queryGenerations(filters = {}) {
    return generationsDomain.query(this.db, filters);
  }

  getTotalCount(filters = {}) {
    return generationsDomain.getTotalCount(this.db, filters);
  }

  getGenerationById(id) {
    return generationsDomain.getById(this.db, id);
  }

  getGenerationByFile(folderName, baseFilename) {
    return generationsDomain.getByFile(this.db, folderName, baseFilename);
  }

  findDuplicateGenerations(phrase, cardType = 'trilingual') {
    const normalizedPhrase = normalizeTagValue(phrase);
    return generationsDomain.listDuplicateCandidates(this.db, cardType).filter(
      (row) => normalizeTagValue(row.phrase) === normalizedPhrase
    );
  }

  importTextbookDraft(payload) {
    return textbooksDomain.importDraft(this.db, payload);
  }

  listTextbookCourses(includeTracks = false) {
    return textbooksDomain.listCourses(this.db, includeTracks);
  }

  getTextbookCourse(id) {
    return textbooksDomain.getCourse(this.db, id);
  }

  getTextbookTrack(id) {
    return textbooksDomain.getTrack(this.db, id);
  }

  verifyTextbookRevision(id, payload = {}) {
    return textbooksDomain.verifyRevision(this.db, id, payload);
  }

  getTextbookReviewSummary(revisionId) {
    return textbookWorkflowDomain.reviewSummary(this.db, revisionId);
  }

  listPendingTextbookReviews(limit = 10) {
    return textbookWorkflowDomain.listPendingTrackReviews(this.db, limit);
  }

  getTextbookRevision(revisionId) {
    return textbookWorkflowDomain.getRevision(this.db, revisionId);
  }

  getTextbookExpression(expressionId) {
    return textbookWorkflowDomain.getCurrentExpression(this.db, expressionId);
  }

  updateTextbookReviewState(revisionId, expressionId, payload = {}) {
    return this.withBusyRetry(() => textbookWorkflowDomain.updateReviewState(
      this.db,
      revisionId,
      expressionId,
      payload
    ));
  }

  updateTextbookReviewStates(revisionId, payload = {}) {
    return this.withBusyRetry(() => textbookWorkflowDomain.updateReviewStates(
      this.db,
      revisionId,
      payload
    ));
  }

  copyTextbookRevision(revisionId, payload = {}) {
    return this.withBusyRetry(() => textbookWorkflowDomain.copyOnWriteRevision(
      this.db,
      revisionId,
      payload
    ));
  }

  createTextbookOperation(trackId, payload = {}) {
    return this.withBusyRetry(() => textbookOperationsDomain.createOperation(this.db, trackId, payload));
  }

  getTextbookOperation(operationId) {
    return textbookOperationsDomain.getOperation(this.db, operationId);
  }

  getTextbookOperationByIdempotencyKey(idempotencyKey) {
    return textbookOperationsDomain.getOperationByIdempotencyKey(this.db, idempotencyKey);
  }

  listTextbookOperationEvents(operationId) {
    return textbookOperationsDomain.listEvents(this.db, operationId);
  }

  claimTextbookOperation(operationId) {
    return this.withBusyRetry(() => textbookOperationsDomain.claimOperation(this.db, operationId));
  }

  updateTextbookOperationStep(operationId, step, status, options = {}) {
    return this.withBusyRetry(() => textbookOperationsDomain.updateStep(
      this.db,
      operationId,
      step,
      status,
      options
    ));
  }

  finishTextbookOperation(operationId, status, options = {}) {
    return this.withBusyRetry(() => textbookOperationsDomain.finishOperation(
      this.db,
      operationId,
      status,
      options
    ));
  }

  retryTextbookOperation(operationId) {
    return this.withBusyRetry(() => textbookOperationsDomain.retryOperation(this.db, operationId));
  }

  requestTextbookOperationCancellation(operationId) {
    return this.withBusyRetry(() => textbookOperationsDomain.requestCancellation(this.db, operationId));
  }

  isTextbookOperationCancellationRequested(operationId) {
    return textbookOperationsDomain.isCancellationRequested(this.db, operationId);
  }

  recoverTextbookOperations() {
    return this.withBusyRetry(() => textbookOperationsDomain.recoverStale(this.db));
  }

  listQueuedTextbookOperationIds() {
    return textbookOperationsDomain.listQueued(this.db);
  }

  listRecentTextbookOperations(limit = 30) {
    return textbookOperationsDomain.listRecent(this.db, limit);
  }

  previewTextbookPublish(id) {
    return textbooksDomain.previewPublish(this.db, id);
  }

  publishTextbookTrack(id, payload = {}) {
    return this.withBusyRetry(() => textbooksDomain.publishTrack(this.db, id, payload));
  }

  enqueueKgSourceSyncJob(descriptor, options = {}) {
    return this.withBusyRetry(() => kgSourceSyncJobsDomain.enqueueJob(this.db, descriptor, options));
  }

  enqueueKgSourceSyncJobs(descriptors, options = {}) {
    return this.withBusyRetry(() => kgSourceSyncJobsDomain.enqueueJobs(this.db, descriptors, options));
  }

  claimNextKgSourceSyncJob(options = {}) {
    return this.withBusyRetry(() => kgSourceSyncJobsDomain.claimNextJob(this.db, options));
  }

  finishKgSourceSyncJob(id, status, result = {}, options = {}) {
    return this.withBusyRetry(() => kgSourceSyncJobsDomain.finishJob(this.db, id, status, result, options));
  }

  failKgSourceSyncJob(id, error, options = {}) {
    return this.withBusyRetry(() => kgSourceSyncJobsDomain.failJob(this.db, id, error, options));
  }

  recoverStaleKgSourceSyncJobs(options = {}) {
    return this.withBusyRetry(() => kgSourceSyncJobsDomain.recoverStaleRunningJobs(this.db, options));
  }

  getNextKgSourceSyncRetryTs() {
    return kgSourceSyncJobsDomain.nextRetryTs(this.db);
  }

  getKgSourceSyncSummary() {
    return kgSourceSyncJobsDomain.summary(this.db);
  }

  listKgSourceSyncJobs(options = {}) {
    return kgSourceSyncJobsDomain.listJobs(this.db, options);
  }

  previewTextbookDerivation(expressionId, payload = {}) {
    return textbooksDomain.previewDerivation(this.db, expressionId, payload);
  }

  createTextbookDerivation(expressionId, payload = {}) {
    return this.withBusyRetry(() => textbooksDomain.createDerivation(this.db, expressionId, payload));
  }

  attachTextbookDerivationJob(derivationId, jobId) {
    return this.withBusyRetry(() => textbooksDomain.attachDerivationJob(this.db, derivationId, jobId));
  }

  syncTextbookDerivationJobStatus(jobId) {
    return this.withBusyRetry(() => textbooksDomain.syncDerivationJobStatus(this.db, jobId));
  }

  upsertTextbookAudioFiles(generationId, rows = []) {
    return this.withBusyRetry(() => textbooksDomain.upsertTextbookAudioFiles(this.db, generationId, rows));
  }

  listTextbookAudioFiles(generationId) {
    return textbooksDomain.listTextbookAudio(this.db, generationId);
  }

  getTextbookAudioFile(audioFileId) {
    return textbooksDomain.getTextbookAudioFile(this.db, audioFileId);
  }

  searchTextbookExpressions(query, limit) {
    return textbooksDomain.searchExpressions(this.db, query, limit);
  }

  getTextbookAsset(id) {
    return textbooksDomain.getAsset(this.db, id);
  }

  markTextbookAssetAvailability(id, availability) {
    return textbooksDomain.markAssetAvailability(this.db, id, availability);
  }

  // ========== Card annotations ==========

  resolveCardAnnotationTarget(targetKind, targetId) {
    return annotationsDomain.resolveTarget(this.db, targetKind, targetId);
  }

  getCardAnnotation(id) {
    return annotationsDomain.getById(this.db, id);
  }

  listCardAnnotations(targetKind, targetId, options = {}) {
    return annotationsDomain.listByTarget(this.db, targetKind, targetId, options);
  }

  listCardAnnotationsByLegacyHighlightId(legacyHighlightId) {
    return annotationsDomain.listByLegacyHighlightId(this.db, legacyHighlightId);
  }

  createCardAnnotation(annotation) {
    return this.withBusyRetry(() => annotationsDomain.insert(this.db, annotation));
  }

  updateCardAnnotation(id, expectedVersion, patch, updatedAtUtc) {
    return this.withBusyRetry(() => annotationsDomain.update(
      this.db,
      id,
      expectedVersion,
      patch,
      updatedAtUtc
    ));
  }

  deleteCardAnnotation(id, expectedVersion, updatedAtUtc) {
    return this.withBusyRetry(() => annotationsDomain.softDelete(
      this.db,
      id,
      expectedVersion,
      updatedAtUtc
    ));
  }

  appendCardAnnotationMigrationEvent(event) {
    return this.withBusyRetry(() => annotationsDomain.appendMigrationEvent(this.db, event));
  }

  listCardAnnotationMigrationEvents(migrationPlanHash) {
    return annotationsDomain.listMigrationEvents(this.db, migrationPlanHash);
  }

  getAnnotationStats(filters = {}) {
    return annotationsDomain.getStats(this.db, filters);
  }

  getPronunciationDocument(targetKind, targetId, sourceContentHash) {
    return pronunciationDomain.getDocument(this.db, targetKind, targetId, sourceContentHash);
  }

  getPronunciationCorrectionEvent(eventKey) {
    return pronunciationDomain.getCorrectionEvent(this.db, eventKey);
  }

  listPronunciationTokens(documentId) {
    return pronunciationDomain.listTokens(this.db, documentId);
  }

  createPronunciationDocument(payload) {
    return this.withBusyRetry(() => pronunciationDomain.createDocument(this.db, payload));
  }

  appendPronunciationCorrection(payload) {
    return this.withBusyRetry(() => pronunciationDomain.appendCorrection(this.db, payload));
  }

  updatePronunciationProjection(payload) {
    return this.withBusyRetry(() => pronunciationDomain.updateProjection(this.db, payload));
  }

  applyPronunciationCorrection(payload) {
    return this.withBusyRetry(() => pronunciationDomain.applyCorrection(this.db, payload));
  }

  /**
   * 统计分析（增强版）
   */
  getStatistics({ provider, dateFrom, dateTo }) {
    return statisticsDomain.getStatistics(this.db, { provider, dateFrom, dateTo });
  }

  fullTextSearch(query, limit = 20) {
    return generationsDomain.fullTextSearch(this.db, query, limit);
  }

  getRecentGenerations(limit = 10) {
    return generationsDomain.getRecent(this.db, limit);
  }

  deleteGeneration(id) {
    return generationsDomain.remove(this.db, id);
  }

  deleteGenerationWithLearningState(id) {
    return generationsDomain.removeWithLearningState(this.db, id);
  }

  listCardTags(generationId, options = {}) {
    return cardTagsDomain.listByGeneration(this.db, generationId, options);
  }

  listActiveCardTagsForGenerations(generationIds = []) {
    return cardTagsDomain.listActiveForGenerations(this.db, generationIds);
  }

  setCardTag(tag) {
    return this.withBusyRetry(() => cardTagsDomain.setTag(this.db, tag));
  }

  getCardTagCounts() {
    return cardTagsDomain.counts(this.db);
  }

  listManualTagDefinitions(options = {}) {
    return manualTagsDomain.listDefinitions(this.db, options);
  }

  getManualTagDefinition(id) {
    return manualTagsDomain.getDefinition(this.db, id);
  }

  createManualTagDefinition(tag) {
    return this.withBusyRetry(() => manualTagsDomain.createDefinition(this.db, tag));
  }

  updateManualTagDefinition(id, expectedVersion, tag) {
    return this.withBusyRetry(() => manualTagsDomain.updateDefinition(
      this.db, id, expectedVersion, tag
    ));
  }

  archiveManualTagDefinition(id, expectedVersion) {
    return this.withBusyRetry(() => manualTagsDomain.archiveDefinition(
      this.db, id, expectedVersion
    ));
  }

  listManualTagsForTarget(targetKind, targetId) {
    return manualTagsDomain.listAssigned(this.db, targetKind, targetId);
  }

  replaceManualTagsForTarget(targetKind, targetId, tagIds) {
    return this.withBusyRetry(() => manualTagsDomain.replaceAssignments(
      this.db, targetKind, targetId, tagIds
    ));
  }

  listManualTagTargets(tagId, options = {}) {
    return manualTagsDomain.listTargets(this.db, tagId, options);
  }

  // ========== Local Chinese glossary ==========

  seedLocalDictionary() {
    localDictionaryDomain.seedCatalog(this.db, readCatalog());
  }

  findLocalDictionaryEntry(language, normalizedForms = []) {
    return localDictionaryDomain.findEntry(this.db, language, normalizedForms);
  }

  findLocalDictionaryEntries(language, normalizedForms = [], options = {}) {
    return localDictionaryDomain.findEntries(this.db, language, normalizedForms, options);
  }

  upsertLocalDictionaryEntry(payload) {
    return this.withBusyRetry(() => localDictionaryDomain.upsertEntry(this.db, payload));
  }

  listLocalDictionarySourceStats() {
    return localDictionaryDomain.listSourceStats(this.db);
  }

  recordLocalGlossaryLookupEvent(payload) {
    return this.withBusyRetry(() => localGlossaryFeedbackDomain.recordEvent(this.db, payload));
  }

  listLocalGlossaryProblemTerms(options = {}) {
    return localGlossaryFeedbackDomain.listProblemTerms(this.db, options);
  }

  getLocalGlossaryOutcomeStats(options = {}) {
    return localGlossaryFeedbackDomain.getOutcomeStats(this.db, options);
  }

  // ========== Language metadata (JLM-A0 shadow) ==========

  ensureLanguageMetadataJob(payload) {
    return this.withBusyRetry(() => languageMetadataDomain.ensureJob(this.db, payload));
  }

  getLanguageMetadataJob(jobId) {
    return languageMetadataDomain.getJob(this.db, jobId);
  }

  claimLanguageMetadataJob(jobId, nowUtc) {
    return this.withBusyRetry(() => languageMetadataDomain.markJobRunning(this.db, jobId, nowUtc));
  }

  claimNextLanguageMetadataJob(nowUtc) {
    return this.withBusyRetry(() => languageMetadataDomain.claimNextJob(this.db, nowUtc));
  }

  recoverRunningLanguageMetadataJobs(nowUtc) {
    return this.withBusyRetry(() => languageMetadataDomain.recoverRunningJobs(this.db, nowUtc));
  }

  markLanguageMetadataJobRunning(jobId, nowUtc) {
    return this.withBusyRetry(() => languageMetadataDomain.markJobRunning(this.db, jobId, nowUtc));
  }

  finishLanguageMetadataJob(jobId, payload) {
    return this.withBusyRetry(() => languageMetadataDomain.finishJob(this.db, jobId, payload));
  }

  insertLanguageMetadataProposal(payload) {
    return this.withBusyRetry(() => languageMetadataDomain.insertProposal(this.db, payload));
  }

  listLanguageMetadataJobs(options = {}) {
    return languageMetadataDomain.listJobs(this.db, options);
  }

  listLanguageMetadataProposals(options = {}) {
    return languageMetadataDomain.listProposals(this.db, options);
  }

  getLanguageMetadataProposal(id) {
    return languageMetadataDomain.getProposal(this.db, id);
  }

  decideLanguageMetadataProposal(payload) {
    return this.withBusyRetry(() => languageMetadataDomain.decideProposal(this.db, payload));
  }

  markLanguageMetadataProposalsStale(options = {}) {
    return this.withBusyRetry(() => languageMetadataDomain.markStaleForOtherHashes(this.db, options));
  }

  getLocalGlossaryEntry(id) {
    return localGlossaryDomain.getEntry(this.db, id);
  }

  findLocalGlossaryEntry(language, normalizedForm, senseKey = 'default') {
    return localGlossaryDomain.findActiveEntry(this.db, language, normalizedForm, senseKey);
  }

  listLocalGlossaryEntries(options = {}) {
    return localGlossaryDomain.listEntries(this.db, options);
  }

  createLocalGlossaryEntry(payload) {
    return this.withBusyRetry(() => localGlossaryDomain.createEntry(this.db, payload));
  }

  updateLocalGlossaryEntry(id, expectedVersion, payload) {
    return this.withBusyRetry(() => localGlossaryDomain.updateEntry(
      this.db, id, expectedVersion, payload
    ));
  }

  archiveLocalGlossaryEntry(id, expectedVersion, updatedAtUtc) {
    return this.withBusyRetry(() => localGlossaryDomain.archiveEntry(
      this.db, id, expectedVersion, updatedAtUtc
    ));
  }

  restoreLocalGlossaryEntry(id, expectedVersion, updatedAtUtc) {
    return this.withBusyRetry(() => localGlossaryDomain.restoreEntry(
      this.db, id, expectedVersion, updatedAtUtc
    ));
  }

  getLocalGlossaryEntryStats() {
    return localGlossaryDomain.getEntryStats(this.db);
  }

  getLocalGlossaryProposal(id) {
    return localGlossaryDomain.getProposal(this.db, id);
  }

  findLocalGlossaryProposalByKey(proposalKey) {
    return localGlossaryDomain.findProposalByKey(this.db, proposalKey);
  }

  createLocalGlossaryProposal(payload) {
    return this.withBusyRetry(() => localGlossaryDomain.createProposal(this.db, payload));
  }

  decideLocalGlossaryProposal(id, status, acceptedEntryId, updatedAtUtc) {
    return this.withBusyRetry(() => localGlossaryDomain.decideProposal(
      this.db, id, status, acceptedEntryId, updatedAtUtc
    ));
  }

  // ========== Card engagement events ==========

  getCardEngagementEventByKey(eventKey) {
    return cardEngagementDomain.getByKey(this.db, eventKey);
  }

  mapCardEngagementEvent(row) {
    return cardEngagementDomain.mapEvent(row);
  }

  insertCardEngagementEvent(event) {
    return this.withBusyRetry(() => cardEngagementDomain.insert(this.db, event));
  }

  aggregateCardEngagement(generation) {
    return cardEngagementDomain.aggregateForCard(this.db, generation);
  }

  listTodayEngagementCards(learningDay) {
    return cardEngagementDomain.listTodayCards(this.db, learningDay);
  }

  aggregateCardEngagementRange(startDay, endDay) {
    return cardEngagementDomain.aggregateRange(this.db, startDay, endDay);
  }

  // ========== Generation jobs ==========
  // Domain extracted to services/db/generationJobs.js; these are thin
  // delegations so external callers (routes, generationJobService, server.js)
  // keep their dbService.METHOD(...) call shape unchanged.

  mapGenerationJobRow(row) {
    return generationJobsDomain.mapRow(row);
  }

  mapGenerationJobEventRow(row) {
    return generationJobsDomain.mapEventRow(row);
  }

  createGenerationJob(payload = {}) {
    return this.withBusyRetry(() => generationJobsDomain.create(this.db, payload));
  }

  appendGenerationJobEvent(jobId, eventType, payload = {}) {
    return this.withBusyRetry(() => generationJobsDomain.appendEvent(this.db, jobId, eventType, payload));
  }

  listGenerationJobEvents(opts = {}) {
    return generationJobsDomain.listEvents(this.db, opts);
  }

  getGenerationJobById(jobId) {
    return generationJobsDomain.getById(this.db, jobId);
  }

  listGenerationJobs(limit = 30) {
    return generationJobsDomain.list(this.db, limit);
  }

  getGenerationJobSummary() {
    return generationJobsDomain.getSummary(this.db);
  }

  hasActiveDuplicateGenerationJob(phraseNormalized, jobType = 'trilingual') {
    return generationJobsDomain.hasActiveDuplicate(this.db, phraseNormalized, jobType);
  }

  updateGenerationJob(jobId, patch = {}) {
    return this.withBusyRetry(() => generationJobsDomain.update(this.db, jobId, patch));
  }

  recoverStaleRunningGenerationJobs() {
    return this.withBusyRetry(() => generationJobsDomain.recoverStaleRunning(this.db));
  }

  takeNextQueuedGenerationJob() {
    return this.withBusyRetry(() => generationJobsDomain.takeNextQueued(this.db));
  }

  retryGenerationJob(jobId) {
    return this.withBusyRetry(() => generationJobsDomain.retry(this.db, jobId));
  }

  clearCompletedGenerationJobs() {
    return this.withBusyRetry(() => generationJobsDomain.clearCompleted(this.db));
  }

  cancelGenerationJob(jobId) {
    return this.withBusyRetry(() => generationJobsDomain.cancel(this.db, jobId));
  }

  getNextQueuedGenerationRetryTs() {
    return generationJobsDomain.getNextQueuedRetryTs(this.db);
  }

  withBusyRetry(operation) {
    return runWithSqliteBusyRetry(operation, {
      maxRetries: SQLITE_BUSY_RETRY_MAX,
      baseDelayMs: SQLITE_BUSY_RETRY_BASE_MS,
      onRetry: ({ attempt, delayMs, error }) => {
        log.warn({ err: error, attempt, delayMs }, 'retrying SQLite busy operation');
      },
    });
  }

  // Test-only: wipe every project table. Gated by E2E_TEST_MODE at the
  // route layer; safe to expose here because it's a no-op on the production
  // singleton unless something explicitly calls it.
  truncateAllForTests() {
    return testResetDomain.truncateAll(this.db);
  }

  /**
   * 关闭数据库连接
   */
  close() {
    this.db.close();
    log.info('database connection closed');
  }
}

// 导出单例
module.exports = new DatabaseService();
// Class itself is exposed so unit tests can spin up isolated in-memory
// instances (`new DatabaseService(':memory:')`). Production code should
// keep using the singleton.
module.exports.DatabaseService = DatabaseService;
