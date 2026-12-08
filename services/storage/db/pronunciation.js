'use strict';

// SQL for pronunciation documents, their tokens and the append-only correction
// events. Revision checks, idempotency and the order of writes are decided in
// services/pronunciation/application/pronunciationDocuments.js.

function mapDocument(row) {
  if (!row) return null;
  return {
    id: row.id,
    persisted: true,
    targetKind: row.target_kind,
    targetId: row.target_id,
    sourceContentHash: row.source_content_hash,
    projectionVersion: row.projection_version,
    status: row.status,
    analyzerVersion: row.analyzer_version,
    dictionaryVersion: row.dictionary_version,
    documentHash: row.document_hash,
    revision: row.revision,
    createdAtUtc: row.created_at_utc,
    updatedAtUtc: row.updated_at_utc,
  };
}

function getCorrectionEvent(db, eventKey) {
  const row = db.prepare('SELECT * FROM pronunciation_correction_events WHERE event_key = ?').get(String(eventKey || ''));
  if (!row) return null;
  return {
    id: row.id,
    eventKey: row.event_key,
    documentId: row.document_id,
    tokenKey: row.token_key,
    eventType: row.event_type,
    payloadHash: row.payload_hash,
    payloadJson: row.payload_json,
    expectedRevision: row.expected_revision,
    resultingRevision: row.resulting_revision,
    createdAtUtc: row.created_at_utc,
  };
}

function mapToken(row) {
  if (!row) return null;
  return {
    id: row.id,
    documentId: row.document_id,
    tokenKey: row.token_key,
    surface: row.surface,
    startCodePoint: row.start_codepoint,
    endCodePoint: row.end_codepoint,
    readingRaw: row.reading_raw,
    readingHiragana: row.reading_hiragana,
    unitKind: row.unit_kind,
    status: row.status,
    source: row.source,
    ruleVersion: row.rule_version,
    evidence: JSON.parse(row.evidence_json || '{}'),
    components: JSON.parse(row.components_json || '[]'),
    createdAtUtc: row.created_at_utc,
    updatedAtUtc: row.updated_at_utc,
  };
}

// The newest document for a target, optionally for one source text.
function getDocument(db, targetKind, targetId, sourceContentHash) {
  const row = db.prepare(`
    SELECT * FROM pronunciation_documents
    WHERE target_kind = ? AND target_id = ?
      AND (? IS NULL OR source_content_hash = ?)
    ORDER BY revision DESC, id DESC LIMIT 1
  `).get(targetKind, Number(targetId), sourceContentHash || null, sourceContentHash || null);
  return mapDocument(row);
}

function getDocumentById(db, documentId) {
  return mapDocument(db.prepare('SELECT * FROM pronunciation_documents WHERE id = ?').get(documentId));
}

// The document for exactly this target and source text, if one exists.
function findDocumentForSource(db, targetKind, targetId, sourceContentHash) {
  return mapDocument(db.prepare(`
    SELECT * FROM pronunciation_documents
    WHERE target_kind = ? AND target_id = ? AND source_content_hash = ?
  `).get(targetKind, targetId, sourceContentHash));
}

function insertDocument(db, document) {
  const result = db.prepare(`
    INSERT INTO pronunciation_documents(
      target_kind, target_id, source_content_hash, projection_version, status,
      analyzer_version, dictionary_version, document_hash, revision,
      created_at_utc, updated_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    document.targetKind,
    document.targetId,
    document.sourceContentHash,
    document.projectionVersion,
    document.status,
    document.analyzerVersion,
    document.dictionaryVersion,
    document.documentHash,
    document.revision,
    document.now,
    document.now,
  );
  return Number(result.lastInsertRowid);
}

function updateDocumentProjection(db, documentId, document) {
  db.prepare(`
    UPDATE pronunciation_documents
    SET projection_version = ?, status = ?, analyzer_version = ?, dictionary_version = ?,
        document_hash = ?, revision = ?, updated_at_utc = ?
    WHERE id = ?
  `).run(
    document.projectionVersion,
    document.status,
    document.analyzerVersion,
    document.dictionaryVersion,
    document.documentHash,
    document.revision,
    document.now,
    documentId,
  );
}

function setDocumentRevision(db, documentId, { revision, documentHash, status, now }) {
  db.prepare('UPDATE pronunciation_documents SET revision = ?, document_hash = ?, status = ?, updated_at_utc = ? WHERE id = ?')
    .run(revision, documentHash, status, now, documentId);
}

function listTokens(db, documentId) {
  return db.prepare(`
    SELECT * FROM pronunciation_tokens
    WHERE document_id = ?
    ORDER BY start_codepoint ASC, end_codepoint ASC, id ASC
  `).all(Number(documentId)).map(mapToken);
}

function insertTokens(db, documentId, tokens, now) {
  const insert = db.prepare(`
    INSERT INTO pronunciation_tokens(
      document_id, token_key, surface, start_codepoint, end_codepoint,
      reading_raw, reading_hiragana, unit_kind, status, source, rule_version,
      evidence_json, components_json, created_at_utc, updated_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const token of tokens) {
    insert.run(
      documentId,
      token.tokenKey,
      token.surface,
      token.startCodePoint,
      token.endCodePoint,
      token.readingRaw || null,
      token.readingHiragana || null,
      token.unitKind || 'word',
      token.status || 'accepted',
      token.source || 'analyzer',
      token.ruleVersion || 'pronunciation-v1',
      JSON.stringify(token.evidence || {}),
      JSON.stringify(token.components || []),
      now,
      now,
    );
  }
}

function replaceTokens(db, documentId, tokens, now) {
  db.prepare('DELETE FROM pronunciation_tokens WHERE document_id = ?').run(documentId);
  insertTokens(db, documentId, tokens, now);
}

function insertCorrectionEvent(db, event) {
  const result = db.prepare(`
    INSERT INTO pronunciation_correction_events(
      event_key, document_id, token_key, event_type, payload_hash, payload_json,
      expected_revision, resulting_revision, created_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    event.eventKey,
    event.documentId,
    event.tokenKey,
    event.eventType,
    event.payloadHash,
    event.payloadJson,
    event.expectedRevision,
    event.resultingRevision,
    event.now,
  );
  return Number(result.lastInsertRowid);
}

module.exports = {
  findDocumentForSource,
  getCorrectionEvent,
  getDocument,
  getDocumentById,
  insertCorrectionEvent,
  insertDocument,
  insertTokens,
  listTokens,
  mapDocument,
  mapToken,
  replaceTokens,
  setDocumentRevision,
  updateDocumentProjection,
};
