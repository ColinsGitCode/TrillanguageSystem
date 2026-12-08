'use strict';

// The textbook background operation state machine: creation with idempotency,
// claiming, step progress, finishing, retry, cancellation and restart recovery.
// Every function takes the SQLite handle, runs in one transaction and records
// each transition in the append-only event log.

const operations = require('../../storage/db/textbookOperations');
const { textbookError } = require('../textbookErrors');
const { nowIso, sha256, stableJson } = require('../domain/textbookHashing');

const KINDS = new Set(['release', 'tts', 'sync']);
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

function payloadHash(value) {
  return sha256(stableJson(value || {}));
}

function appendEvent(db, operationId, event = {}, timestamp = nowIso()) {
  const sequence = operations.nextEventSequence(db, operationId);
  const operation = operations.getOperationStatus(db, operationId);
  if (!operation) throw textbookError('TEXTBOOK_OPERATION_NOT_FOUND', 404);
  operations.insertEvent(db, operationId, {
    sequence,
    eventType: event.eventType || 'status',
    step: event.step || null,
    status: event.status || operation.status,
    publicSummary: event.publicSummary || null,
    errorCode: event.errorCode || null,
    retryable: event.retryable ? 1 : 0,
    timestamp,
  });
  return sequence;
}

function createOperation(db, trackId, payload = {}) {
  const kind = String(payload.kind || '');
  const idempotencyKey = String(payload.idempotencyKey || '').trim();
  if (!KINDS.has(kind)) throw textbookError('TEXTBOOK_OPERATION_KIND_INVALID', 400);
  if (!idempotencyKey || idempotencyKey.length > 160) {
    throw textbookError('TEXTBOOK_IDEMPOTENCY_KEY_INVALID', 400);
  }
  const timestamp = nowIso();
  const commandPayload = payload.payload || {};
  const hash = payloadHash(commandPayload);
  return db.transaction(() => {
    const existing = operations.getOperationByIdempotencyKey(db, idempotencyKey);
    if (existing) {
      const sameIdentity = Number(existing.track_id) === Number(trackId)
        && existing.kind === kind
        && String(existing.preview_revision || '') === String(payload.previewRevision || '')
        && existing.payload_hash === hash;
      if (!sameIdentity) throw textbookError('TEXTBOOK_IDEMPOTENCY_CONFLICT', 409);
      return existing;
    }
    const track = operations.getTrackRevisionTarget(db, trackId);
    if (!track) throw textbookError('TEXTBOOK_TRACK_NOT_FOUND', 404);
    if (!track.revision_id) throw textbookError('TEXTBOOK_REVISION_NOT_FOUND', 409);
    const active = operations.findActiveOperation(db, trackId, kind);
    if (active) throw textbookError('TEXTBOOK_OPERATION_ACTIVE', 409, { operationId: active.id });
    const operationId = operations.insertOperation(db, {
      trackId,
      trackRevisionId: track.revision_id,
      kind,
      status: 'queued',
      idempotencyKey,
      payloadHash: hash,
      previewRevision: payload.previewRevision || null,
      resultJson: JSON.stringify({ command: commandPayload, steps: {} }),
      publicSummary: '已加入后台队列',
      timestamp,
    });
    appendEvent(db, operationId, {
      eventType: 'created',
      status: 'queued',
      publicSummary: '后台任务已创建',
    }, timestamp);
    return operations.getOperation(db, operationId);
  })();
}

function claimOperation(db, operationId) {
  const timestamp = nowIso();
  return db.transaction(() => {
    if (!operations.claimQueuedOperation(db, operationId, timestamp)) return null;
    appendEvent(db, operationId, {
      eventType: 'claimed',
      status: 'running',
      publicSummary: '后台处理已开始',
    }, timestamp);
    return operations.getOperation(db, operationId);
  })();
}

function updateStep(db, operationId, step, status, options = {}) {
  const timestamp = nowIso();
  return db.transaction(() => {
    const operation = operations.getOperation(db, operationId);
    if (!operation) throw textbookError('TEXTBOOK_OPERATION_NOT_FOUND', 404);
    const result = operation.result || {};
    result.steps = {
      ...(result.steps || {}),
      [step]: {
        status,
        errorCode: options.errorCode || null,
        retryable: Boolean(options.retryable),
        summary: options.publicSummary || null,
        ...(Object.hasOwn(options, 'result') ? { result: options.result } : {}),
      },
    };
    operations.updateOperationStep(db, operationId, {
      step,
      resultJson: JSON.stringify(result),
      publicSummary: options.publicSummary || operation.public_summary,
      timestamp,
    });
    appendEvent(db, operationId, {
      eventType: 'step',
      step,
      status,
      publicSummary: options.publicSummary,
      errorCode: options.errorCode,
      retryable: options.retryable,
    }, timestamp);
    return operations.getOperation(db, operationId);
  })();
}

function finishOperation(db, operationId, status, options = {}) {
  if (!['succeeded', 'partially_failed', 'failed', 'cancelled'].includes(status)) {
    throw textbookError('TEXTBOOK_OPERATION_STATUS_INVALID', 400);
  }
  const timestamp = nowIso();
  return db.transaction(() => {
    const operation = operations.getOperation(db, operationId);
    if (!operation) throw textbookError('TEXTBOOK_OPERATION_NOT_FOUND', 404);
    const result = { ...(operation.result || {}), ...(options.result || {}) };
    operations.updateOperationOutcome(db, operationId, {
      status,
      resultJson: JSON.stringify(result),
      publicSummary: options.publicSummary || status,
      errorCode: options.errorCode || null,
      finishedAt: TERMINAL.has(status) || status === 'partially_failed' ? timestamp : null,
      timestamp,
    });
    appendEvent(db, operationId, {
      eventType: 'finished',
      status,
      publicSummary: options.publicSummary,
      errorCode: options.errorCode,
      retryable: status === 'failed' || status === 'partially_failed',
    }, timestamp);
    return operations.getOperation(db, operationId);
  })();
}

function retryOperation(db, operationId) {
  const timestamp = nowIso();
  return db.transaction(() => {
    const operation = operations.getOperation(db, operationId);
    if (!operation) throw textbookError('TEXTBOOK_OPERATION_NOT_FOUND', 404);
    if (!['failed', 'partially_failed', 'cancelled'].includes(operation.status)) {
      throw textbookError('TEXTBOOK_OPERATION_NOT_RETRYABLE', 409);
    }
    const result = { ...(operation.result || {}) };
    delete result.cancelRequested;
    delete result.cancelRequestedAtUtc;
    result.steps = Object.fromEntries(
      Object.entries(result.steps || {}).map(([step, value]) => [
        step,
        value?.status === 'succeeded'
          ? value
          : {
              ...value,
              status: 'queued',
              errorCode: null,
              retryable: false,
              summary: '等待继续',
            },
      ])
    );
    operations.requeueOperation(db, operationId, {
      resultJson: JSON.stringify(result),
      publicSummary: '未完成步骤已重新加入队列',
      timestamp,
    });
    appendEvent(db, operationId, {
      eventType: 'retry',
      status: 'queued',
      publicSummary: '仅未完成步骤重新加入队列',
    }, timestamp);
    return operations.getOperation(db, operationId);
  })();
}

function requestCancellation(db, operationId) {
  const timestamp = nowIso();
  return db.transaction(() => {
    const operation = operations.getOperation(db, operationId);
    if (!operation) throw textbookError('TEXTBOOK_OPERATION_NOT_FOUND', 404);
    if (!['queued', 'running'].includes(operation.status)) {
      throw textbookError('TEXTBOOK_OPERATION_NOT_CANCELLABLE', 409);
    }
    const result = {
      ...(operation.result || {}),
      cancelRequested: true,
      cancelRequestedAtUtc: timestamp,
    };
    const queued = operation.status === 'queued';
    operations.updateOperationCancellation(db, operationId, {
      status: queued ? 'cancelled' : 'running',
      resultJson: JSON.stringify(result),
      publicSummary: queued ? '任务已取消，尚未开始处理' : '正在停止当前步骤',
      finishedAt: queued ? timestamp : null,
      timestamp,
    });
    appendEvent(db, operationId, {
      eventType: queued ? 'cancelled' : 'cancel_requested',
      status: queued ? 'cancelled' : 'running',
      publicSummary: queued ? '任务已取消，尚未开始处理' : '已请求停止当前步骤',
      retryable: true,
    }, timestamp);
    return operations.getOperation(db, operationId);
  })();
}

// After a restart nothing is running: unfinished work is queued again, and a
// stop that was requested before the restart completes as cancelled.
function recoverStale(db) {
  const timestamp = nowIso();
  return db.transaction(() => {
    const stale = operations.listRunningOperations(db);
    for (const row of stale) {
      const cancelled = Boolean(row.result?.cancelRequested);
      operations.updateOperationRecovery(db, row.id, {
        status: cancelled ? 'cancelled' : 'queued',
        publicSummary: cancelled ? '停止请求已在服务重启后完成' : '服务重启后恢复',
        finishedAt: cancelled ? timestamp : null,
        timestamp,
      });
      appendEvent(db, row.id, {
        eventType: cancelled ? 'cancelled' : 'restart-recovery',
        status: cancelled ? 'cancelled' : 'queued',
        publicSummary: cancelled ? '停止请求已在服务重启后完成' : '服务重启后恢复',
        retryable: cancelled,
      }, timestamp);
    }
    return stale.length;
  })();
}

module.exports = {
  appendEvent,
  claimOperation,
  createOperation,
  finishOperation,
  payloadHash,
  recoverStale,
  requestCancellation,
  retryOperation,
  updateStep,
};
