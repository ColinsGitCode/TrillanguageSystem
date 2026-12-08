'use strict';

// Writes to a pronunciation document: creating or refreshing its projection and
// recording human corrections. Every write names the document revision the
// caller read, so a stale view never overwrites newer tokens; a repeated
// correction event is answered from the stored event instead of being applied
// twice, and an event key reused for a different payload is a conflict.

const documents = require('../../storage/db/pronunciation');

function pronunciationError(code, message, status) {
  const error = new Error(message);
  error.code = code;
  if (status !== undefined) error.status = status;
  return error;
}

function documentNotFound() {
  return pronunciationError('PRONUNCIATION_DOCUMENT_NOT_FOUND', 'Pronunciation document not found');
}

function revisionStale() {
  return pronunciationError('PRONUNCIATION_REVISION_STALE', 'Pronunciation document revision is stale', 409);
}

function eventConflict() {
  return pronunciationError(
    'PRONUNCIATION_EVENT_CONFLICT',
    'Pronunciation correction event conflicts with existing event',
    409
  );
}

// Creates the document for a target's source text. The same projection again is
// a no-op; a different projection replaces the tokens only when the caller holds
// the current revision.
function createDocument(db, payload = {}) {
  const now = payload.now || new Date().toISOString();
  const transaction = db.transaction(() => {
    const existing = documents.findDocumentForSource(db, payload.targetKind, payload.targetId, payload.sourceContentHash);
    if (existing && existing.documentHash === payload.documentHash) {
      return { document: existing, created: false, tokens: documents.listTokens(db, existing.id) };
    }
    if (existing) {
      if (Number(payload.expectedRevision || 0) !== existing.revision) throw revisionStale();
      documents.updateDocumentProjection(db, existing.id, {
        projectionVersion: payload.projectionVersion || existing.projectionVersion,
        status: payload.status || 'ready',
        analyzerVersion: payload.analyzerVersion || existing.analyzerVersion,
        dictionaryVersion: payload.dictionaryVersion || existing.dictionaryVersion,
        documentHash: payload.documentHash,
        revision: existing.revision + 1,
        now,
      });
      documents.replaceTokens(db, existing.id, payload.tokens || [], now);
      return {
        document: documents.getDocumentById(db, existing.id),
        created: false,
        tokens: documents.listTokens(db, existing.id),
      };
    }
    const id = documents.insertDocument(db, {
      targetKind: payload.targetKind,
      targetId: payload.targetId,
      sourceContentHash: payload.sourceContentHash,
      projectionVersion: payload.projectionVersion || 'pronunciation-plain-text-v1',
      status: payload.status || 'ready',
      analyzerVersion: payload.analyzerVersion || 'unknown',
      dictionaryVersion: payload.dictionaryVersion || 'ja-pronunciation-v1',
      documentHash: payload.documentHash,
      revision: Number(payload.revision || 1),
      now,
    });
    documents.insertTokens(db, id, payload.tokens || [], now);
    return { document: documents.getDocumentById(db, id), created: true, tokens: documents.listTokens(db, id) };
  });
  return transaction();
}

// Replaces an existing document's tokens with a fresh projection.
function updateProjection(db, payload = {}) {
  const now = payload.now || new Date().toISOString();
  const transaction = db.transaction(() => {
    const current = documents.getDocumentById(db, payload.documentId);
    if (!current) throw documentNotFound();
    if (Number(payload.expectedRevision) !== current.revision) throw revisionStale();
    documents.setDocumentRevision(db, current.id, {
      revision: current.revision + 1,
      documentHash: payload.documentHash,
      status: payload.status || current.status,
      now,
    });
    documents.replaceTokens(db, current.id, payload.tokens || [], now);
    return { document: documents.getDocumentById(db, current.id), tokens: documents.listTokens(db, current.id) };
  });
  return transaction();
}

// Records a correction event without changing the document's tokens.
function appendCorrection(db, payload = {}) {
  const body = String(payload.payloadJson || '{}');
  const existing = documents.getCorrectionEvent(db, payload.eventKey);
  if (existing) {
    if (existing.payloadHash !== payload.payloadHash) throw eventConflict();
    return { id: existing.id, eventKey: existing.eventKey, idempotent: true };
  }
  const current = documents.getDocumentById(db, payload.documentId);
  if (!current) throw documentNotFound();
  if (Number(payload.expectedRevision) !== current.revision) throw revisionStale();
  const id = documents.insertCorrectionEvent(db, {
    eventKey: payload.eventKey,
    documentId: payload.documentId,
    tokenKey: payload.tokenKey,
    eventType: payload.eventType,
    payloadHash: payload.payloadHash,
    payloadJson: body,
    expectedRevision: current.revision,
    resultingRevision: current.revision + 1,
    now: payload.now || new Date().toISOString(),
  });
  return { id, eventKey: payload.eventKey, idempotent: false };
}

// Records a correction event and applies its tokens as the next revision.
function applyCorrection(db, payload = {}) {
  const now = payload.now || new Date().toISOString();
  const transaction = db.transaction(() => {
    const current = documents.getDocumentById(db, payload.documentId);
    if (!current) throw documentNotFound();
    const existing = documents.getCorrectionEvent(db, payload.eventKey);
    if (existing) {
      if (existing.payloadHash !== payload.payloadHash) throw eventConflict();
      return {
        event: { id: existing.id, eventKey: existing.eventKey },
        document: current,
        tokens: documents.listTokens(db, current.id),
        idempotent: true,
      };
    }
    if (Number(payload.expectedRevision) !== current.revision) throw revisionStale();
    const eventId = documents.insertCorrectionEvent(db, {
      eventKey: payload.eventKey,
      documentId: current.id,
      tokenKey: payload.tokenKey,
      eventType: payload.eventType,
      payloadHash: payload.payloadHash,
      payloadJson: payload.payloadJson,
      expectedRevision: current.revision,
      resultingRevision: current.revision + 1,
      now,
    });
    documents.setDocumentRevision(db, current.id, {
      revision: current.revision + 1,
      documentHash: payload.documentHash,
      status: payload.status || current.status,
      now,
    });
    documents.replaceTokens(db, current.id, payload.tokens || [], now);
    return {
      event: { id: eventId, eventKey: payload.eventKey },
      document: documents.getDocumentById(db, current.id),
      tokens: documents.listTokens(db, current.id),
      idempotent: false,
    };
  });
  return transaction();
}

// The writes above on databaseService's connection, each retried on SQLITE_BUSY.
function createPronunciationDocumentStore({ dbService }) {
  const read = (query) => (...args) => query(dbService.db, ...args);
  const write = (command) => (payload) => dbService.withBusyRetry(() => command(dbService.db, payload));
  return {
    getDocument: read(documents.getDocument),
    getCorrectionEvent: read(documents.getCorrectionEvent),
    listTokens: read(documents.listTokens),
    createDocument: write(createDocument),
    updateProjection: write(updateProjection),
    applyCorrection: write(applyCorrection),
  };
}

module.exports = {
  appendCorrection,
  applyCorrection,
  createDocument,
  createPronunciationDocumentStore,
  updateProjection,
};
