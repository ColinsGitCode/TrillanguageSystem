'use strict';

// SQL for textbook revisions and their per-expression review states. Review
// transitions and copy-on-write editing are decided in
// services/textbooks/application/reviewCommands.js.

function nowIso() {
  return new Date().toISOString();
}

function reviewStateForConfidence(confidenceJson) {
  let confidence = {};
  try {
    confidence = JSON.parse(confidenceJson || '{}');
  } catch {
    return { status: 'needs_attention', reasonCode: 'invalid-confidence' };
  }
  const values = Object.values(confidence).map(Number).filter(Number.isFinite);
  return values.length && Math.min(...values) < 0.85
    ? { status: 'needs_attention', reasonCode: 'low-confidence' }
    : { status: 'pending', reasonCode: null };
}

function ensureReviewStates(db, trackId, revisionId, timestamp = nowIso()) {
  const rows = db.prepare(`
    SELECT er.id AS expression_revision_id, er.expression_id, er.confidence_json
    FROM textbook_expression_revisions er
    WHERE er.revision_id = ?
  `).all(Number(revisionId));
  const insert = db.prepare(`
    INSERT INTO textbook_expression_review_states(
      track_id, track_revision_id, expression_id, expression_revision_id,
      status, reason_code, created_at_utc, updated_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(track_revision_id, expression_id) DO NOTHING
  `);
  for (const row of rows) {
    const initial = reviewStateForConfidence(row.confidence_json);
    insert.run(
      Number(trackId),
      Number(revisionId),
      Number(row.expression_id),
      Number(row.expression_revision_id),
      initial.status,
      initial.reasonCode,
      timestamp,
      timestamp
    );
  }
}

function listReviewStates(db, revisionId) {
  return db.prepare(`
    SELECT rs.*, e.expression_key, er.display_ordinal
    FROM textbook_expression_review_states rs
    JOIN textbook_expressions e ON e.id = rs.expression_id
    JOIN textbook_expression_revisions er ON er.id = rs.expression_revision_id
    WHERE rs.track_revision_id = ?
    ORDER BY er.display_ordinal
  `).all(Number(revisionId));
}

function getRevisionRow(db, revisionId) {
  return db.prepare(`
    SELECT r.*, t.title AS track_title, t.status AS track_status
    FROM textbook_track_revisions r
    JOIN textbook_tracks t ON t.id = r.track_id
    WHERE r.id = ?
  `).get(Number(revisionId));
}

function listRevisionExpressions(db, revisionId) {
  return db.prepare(`
    SELECT er.*, e.expression_key, e.lifecycle
    FROM textbook_expression_revisions er
    JOIN textbook_expressions e ON e.id = er.expression_id
    WHERE er.revision_id = ?
    ORDER BY er.display_ordinal
  `).all(Number(revisionId));
}

function getCurrentExpression(db, expressionId) {
  return db.prepare(`
    SELECT er.*, e.expression_key, e.lifecycle,
      t.id AS track_id, t.track_number, t.status AS track_status,
      c.course_key, c.title AS course_title
    FROM textbook_expressions e
    JOIN textbook_tracks t ON t.id = e.track_id
    JOIN textbook_courses c ON c.id = t.course_id
    JOIN textbook_expression_revisions er
      ON er.expression_id = e.id
     AND er.revision_id = COALESCE(t.pending_revision_id, t.current_revision_id)
    WHERE e.id = ?
    LIMIT 1
  `).get(Number(expressionId)) || null;
}

function reviewSummary(db, revisionId) {
  const rows = listReviewStates(db, revisionId);
  return {
    total: rows.length,
    confirmed: rows.filter((row) => row.status === 'confirmed').length,
    needsAttention: rows.filter((row) => row.status === 'needs_attention').length,
    pending: rows.filter((row) => row.status === 'pending').length,
    rows,
  };
}

function listPendingTrackReviews(db, limit = 10) {
  const normalizedLimit = Math.min(Math.max(Number(limit) || 10, 1), 30);
  return db.prepare(`
    SELECT
      t.id AS track_id,
      t.title AS track_title,
      t.track_number,
      t.status AS track_status,
      r.id AS revision_id,
      r.expression_count,
      COUNT(rs.id) AS review_total,
      SUM(CASE WHEN rs.status = 'confirmed' THEN 1 ELSE 0 END) AS confirmed,
      SUM(CASE WHEN rs.status = 'pending' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN rs.status = 'needs_attention' THEN 1 ELSE 0 END) AS needs_attention,
      MAX(COALESCE(rs.updated_at_utc, t.updated_at_utc)) AS updated_at_utc
    FROM textbook_tracks t
    JOIN textbook_track_revisions r
      ON r.id = COALESCE(t.pending_revision_id, t.current_revision_id)
    LEFT JOIN textbook_expression_review_states rs
      ON rs.track_revision_id = r.id
    WHERE t.status IN ('draft', 'verified')
      AND NOT EXISTS (
        SELECT 1
        FROM textbook_operations op
        WHERE op.track_id = t.id
          AND op.kind = 'release'
          AND op.status IN ('queued', 'running', 'partially_failed', 'failed')
      )
    GROUP BY t.id, r.id
    HAVING t.status = 'verified'
      OR SUM(CASE WHEN rs.status IN ('pending', 'needs_attention') THEN 1 ELSE 0 END) > 0
      OR (COUNT(rs.id) = 0 AND r.expression_count > 0)
    ORDER BY updated_at_utc DESC, t.id DESC
    LIMIT ?
  `).all(normalizedLimit);
}

function getRevisionReviewLock(db, revisionId) {
  return db.prepare(`
    SELECT id, track_id, status FROM textbook_track_revisions WHERE id = ?
  `).get(Number(revisionId));
}

function getReviewState(db, revisionId, expressionId) {
  return db.prepare(`
    SELECT * FROM textbook_expression_review_states
    WHERE track_revision_id = ? AND expression_id = ?
  `).get(Number(revisionId), Number(expressionId));
}

function getReviewStateById(db, reviewStateId) {
  return db.prepare('SELECT * FROM textbook_expression_review_states WHERE id = ?').get(reviewStateId);
}

function updateReviewState(db, reviewStateId, { status, reasonCode, reviewer, confirmedAt, timestamp }) {
  db.prepare(`
    UPDATE textbook_expression_review_states
    SET status = ?, reason_code = ?, reviewer = ?, confirmed_at_utc = ?,
      revision = revision + 1, updated_at_utc = ?
    WHERE id = ?
  `).run(status, reasonCode, reviewer, confirmedAt, timestamp, reviewStateId);
}

function getRevisionWithTrack(db, revisionId) {
  return db.prepare(`
    SELECT r.*, t.pending_revision_id, t.current_revision_id, t.status AS track_status
    FROM textbook_track_revisions r
    JOIN textbook_tracks t ON t.id = r.track_id
    WHERE r.id = ?
  `).get(Number(revisionId));
}

function nextRevisionNumber(db, trackId) {
  return Number(db.prepare(`
    SELECT COALESCE(MAX(revision_number), 0) + 1 AS value
    FROM textbook_track_revisions WHERE track_id = ?
  `).get(trackId).value);
}

function insertTrackRevision(db, revision) {
  return Number(db.prepare(`
    INSERT INTO textbook_track_revisions(
      track_id, revision_number, parent_revision_id, status, origin,
      manifest_schema_version, manifest_relative_path, manifest_hash, source_fingerprint,
      content_hash, projection_hash, expression_count, skill_name, skill_version,
      skill_input_summary_json, change_summary_json, created_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    revision.trackId,
    revision.revisionNumber,
    revision.parentRevisionId,
    revision.status,
    revision.origin,
    revision.manifestSchemaVersion,
    revision.manifestRelativePath,
    revision.manifestHash,
    revision.sourceFingerprint,
    revision.contentHash,
    revision.projectionHash,
    revision.expressionCount,
    revision.skillName,
    revision.skillVersion,
    revision.skillInputSummaryJson,
    revision.changeSummaryJson,
    revision.timestamp
  ).lastInsertRowid);
}

function copyRevisionAssets(db, fromRevisionId, toRevisionId) {
  db.prepare(`
    INSERT INTO textbook_track_assets(
      revision_id, asset_key, kind, ordinal, relative_path, sha256, byte_size,
      mime_type, duration_ms, availability, observed_mtime_ms, verified_at_utc
    )
    SELECT ?, asset_key, kind, ordinal, relative_path, sha256, byte_size,
      mime_type, duration_ms, availability, observed_mtime_ms, verified_at_utc
    FROM textbook_track_assets WHERE revision_id = ?
  `).run(toRevisionId, fromRevisionId);
}

function insertExpressionRevision(db, row) {
  return Number(db.prepare(`
    INSERT INTO textbook_expression_revisions(
      revision_id, expression_id, display_ordinal, official_en_text, official_ja_text,
      zh_cue_text, ja_ruby_html, phrase_analysis_json, grammar_points_json,
      confidence_json, source_spans_json, provenance_json, editor_note,
      en_unit_hash, ja_unit_hash, created_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    row.revisionId,
    row.expressionId,
    row.displayOrdinal,
    row.officialEnText,
    row.officialJaText,
    row.zhCueText,
    row.jaRubyHtml,
    row.phraseAnalysisJson,
    row.grammarPointsJson,
    row.confidenceJson,
    row.sourceSpansJson,
    row.provenanceJson,
    row.editorNote,
    row.enUnitHash,
    row.jaUnitHash,
    row.timestamp
  ).lastInsertRowid);
}

function insertReviewState(db, state) {
  db.prepare(`
    INSERT INTO textbook_expression_review_states(
      track_id, track_revision_id, expression_id, expression_revision_id,
      status, reason_code, reviewer, confirmed_at_utc, revision, created_at_utc, updated_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `).run(
    state.trackId,
    state.revisionId,
    state.expressionId,
    state.expressionRevisionId,
    state.status,
    state.reasonCode,
    state.reviewer,
    state.confirmedAt,
    state.timestamp,
    state.timestamp
  );
}

function setTrackPendingRevision(db, trackId, revisionId, timestamp) {
  db.prepare(`
    UPDATE textbook_tracks
    SET pending_revision_id = ?, updated_at_utc = ?
    WHERE id = ?
  `).run(revisionId, timestamp, trackId);
}

module.exports = {
  copyRevisionAssets,
  ensureReviewStates,
  getCurrentExpression,
  getReviewState,
  getReviewStateById,
  getRevisionReviewLock,
  getRevisionRow,
  getRevisionWithTrack,
  insertExpressionRevision,
  insertReviewState,
  insertTrackRevision,
  listPendingTrackReviews,
  listReviewStates,
  listRevisionExpressions,
  nextRevisionNumber,
  reviewSummary,
  setTrackPendingRevision,
  updateReviewState,
};
