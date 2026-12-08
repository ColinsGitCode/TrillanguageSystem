'use strict';

// SQL for textbook background operations and their append-only event log.
// Which transitions are allowed, idempotency and the public summaries belong to
// services/textbooks/application/operationCommands.js.

function parseJson(value, fallback) {
  try {
    return JSON.parse(value || '');
  } catch {
    return fallback;
  }
}

function mapOperation(row) {
  if (!row) return null;
  return { ...row, result: parseJson(row.result_json, {}) };
}

function getOperationByIdempotencyKey(db, idempotencyKey) {
  const key = String(idempotencyKey || '').trim();
  if (!key) return null;
  return mapOperation(db.prepare(`
    SELECT * FROM textbook_operations WHERE idempotency_key = ?
  `).get(key));
}

function getOperation(db, operationId) {
  return mapOperation(db.prepare('SELECT * FROM textbook_operations WHERE id = ?').get(Number(operationId)));
}

function getOperationStatus(db, operationId) {
  return db.prepare('SELECT status FROM textbook_operations WHERE id = ?').get(Number(operationId));
}

function nextEventSequence(db, operationId) {
  return Number(db.prepare(`
    SELECT COALESCE(MAX(sequence), 0) + 1 AS value
    FROM textbook_operation_events WHERE operation_id = ?
  `).get(Number(operationId)).value);
}

function insertEvent(db, operationId, event) {
  db.prepare(`
    INSERT INTO textbook_operation_events(
      operation_id, sequence, event_type, step, status,
      public_summary, error_code, retryable, occurred_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    Number(operationId),
    event.sequence,
    event.eventType,
    event.step,
    event.status,
    event.publicSummary,
    event.errorCode,
    event.retryable,
    event.timestamp
  );
}

function getTrackRevisionTarget(db, trackId) {
  return db.prepare(`
    SELECT id, COALESCE(pending_revision_id, current_revision_id) AS revision_id
    FROM textbook_tracks WHERE id = ?
  `).get(Number(trackId));
}

function findActiveOperation(db, trackId, kind) {
  return db.prepare(`
    SELECT id FROM textbook_operations
    WHERE track_id = ? AND kind = ? AND status IN ('queued', 'running')
  `).get(Number(trackId), kind);
}

function insertOperation(db, operation) {
  return Number(db.prepare(`
    INSERT INTO textbook_operations(
      track_id, track_revision_id, kind, status, idempotency_key, payload_hash,
      preview_revision, result_json, public_summary, created_at_utc, updated_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    Number(operation.trackId),
    Number(operation.trackRevisionId),
    operation.kind,
    operation.status,
    operation.idempotencyKey,
    operation.payloadHash,
    operation.previewRevision,
    operation.resultJson,
    operation.publicSummary,
    operation.timestamp,
    operation.timestamp
  ).lastInsertRowid);
}

// Atomically moves a queued operation to running; returns how many rows changed.
function claimQueuedOperation(db, operationId, timestamp) {
  return db.prepare(`
    UPDATE textbook_operations
    SET status = 'running', attempts = attempts + 1, started_at_utc = ?,
      finished_at_utc = NULL, error_code = NULL, updated_at_utc = ?
    WHERE id = ? AND status = 'queued'
  `).run(timestamp, timestamp, Number(operationId)).changes;
}

function updateOperationStep(db, operationId, { step, resultJson, publicSummary, timestamp }) {
  db.prepare(`
    UPDATE textbook_operations
    SET current_step = ?, result_json = ?, public_summary = ?, updated_at_utc = ?
    WHERE id = ?
  `).run(step, resultJson, publicSummary, timestamp, Number(operationId));
}

function updateOperationOutcome(db, operationId, { status, resultJson, publicSummary, errorCode, finishedAt, timestamp }) {
  db.prepare(`
    UPDATE textbook_operations
    SET status = ?, result_json = ?, public_summary = ?, error_code = ?,
      finished_at_utc = ?, updated_at_utc = ?
    WHERE id = ?
  `).run(status, resultJson, publicSummary, errorCode, finishedAt, timestamp, Number(operationId));
}

function requeueOperation(db, operationId, { resultJson, publicSummary, timestamp }) {
  db.prepare(`
    UPDATE textbook_operations
    SET status = 'queued', error_code = NULL, finished_at_utc = NULL,
      current_step = NULL, result_json = ?,
      public_summary = ?, updated_at_utc = ?
    WHERE id = ?
  `).run(resultJson, publicSummary, timestamp, Number(operationId));
}

function updateOperationCancellation(db, operationId, { status, resultJson, publicSummary, finishedAt, timestamp }) {
  db.prepare(`
    UPDATE textbook_operations
    SET status = ?, result_json = ?, public_summary = ?,
      finished_at_utc = ?, updated_at_utc = ?
    WHERE id = ?
  `).run(status, resultJson, publicSummary, finishedAt, timestamp, Number(operationId));
}

function listRunningOperations(db) {
  return db.prepare("SELECT * FROM textbook_operations WHERE status = 'running'").all().map(mapOperation);
}

function updateOperationRecovery(db, operationId, { status, publicSummary, finishedAt, timestamp }) {
  db.prepare(`
    UPDATE textbook_operations
    SET status = ?, public_summary = ?, finished_at_utc = ?, updated_at_utc = ?
    WHERE id = ?
  `).run(status, publicSummary, finishedAt, timestamp, operationId);
}

function listEvents(db, operationId) {
  return db.prepare(`
    SELECT * FROM textbook_operation_events
    WHERE operation_id = ?
    ORDER BY sequence
  `).all(Number(operationId));
}

function isCancellationRequested(db, operationId) {
  return Boolean(getOperation(db, operationId)?.result?.cancelRequested);
}

function listQueued(db) {
  return db.prepare(`
    SELECT id FROM textbook_operations WHERE status = 'queued' ORDER BY id
  `).all().map((row) => Number(row.id));
}

function listRecent(db, limit = 30) {
  const safeLimit = Math.min(Math.max(Number(limit || 30), 1), 100);
  return db.prepare(`
    SELECT operation.*, track.title AS track_title, track.track_number,
      course.title AS course_title
    FROM textbook_operations operation
    JOIN textbook_tracks track ON track.id = operation.track_id
    JOIN textbook_courses course ON course.id = track.course_id
    ORDER BY operation.id DESC
    LIMIT ?
  `).all(safeLimit).map(mapOperation);
}

module.exports = {
  claimQueuedOperation,
  findActiveOperation,
  getOperation,
  getOperationByIdempotencyKey,
  getOperationStatus,
  getTrackRevisionTarget,
  insertEvent,
  insertOperation,
  isCancellationRequested,
  listEvents,
  listQueued,
  listRecent,
  listRunningOperations,
  nextEventSequence,
  requeueOperation,
  updateOperationCancellation,
  updateOperationOutcome,
  updateOperationRecovery,
  updateOperationStep,
};
