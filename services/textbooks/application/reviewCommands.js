'use strict';

// Human review of a draft revision and copy-on-write editing. Review states
// change only while the revision is a draft; an edit never rewrites an existing
// revision but creates the next draft, carrying over every other expression's
// review state and asking for the edited expression to be reviewed again.

const revisions = require('../../storage/db/textbookWorkflow');
const { textbookError } = require('../textbookErrors');
const {
  applyAffectedExpressionHashes,
  nowIso,
  sha256,
  stableJson,
} = require('../domain/textbookHashing');

const REVIEW_STATES = new Set(['pending', 'needs_attention', 'confirmed']);
const EDITABLE_FIELDS = Object.freeze({
  officialEnText: 'official_en_text',
  officialJaText: 'official_ja_text',
  zhCueText: 'zh_cue_text',
  jaRubyHtml: 'ja_ruby_html',
  phraseAnalysisJson: 'phrase_analysis_json',
  grammarPointsJson: 'grammar_points_json',
  editorNote: 'editor_note',
});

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

// Gives every expression of a revision a review state; an expression whose
// extraction confidence is low starts as needs_attention.
function ensureReviewStates(db, trackId, revisionId, timestamp = nowIso()) {
  const states = revisions.listReviewSeeds(db, revisionId).map((row) => {
    const initial = reviewStateForConfidence(row.confidence_json);
    return {
      trackId: Number(trackId),
      revisionId: Number(revisionId),
      expressionId: Number(row.expression_id),
      expressionRevisionId: Number(row.expression_revision_id),
      status: initial.status,
      reasonCode: initial.reasonCode,
      timestamp,
    };
  });
  revisions.insertMissingReviewStates(db, states);
}

// Reading a revision also creates any review state it is missing.
function getRevision(db, revisionId) {
  const revision = revisions.getRevisionRow(db, revisionId);
  if (!revision) return null;
  ensureReviewStates(db, revision.track_id, revision.id);
  const expressions = revisions.listRevisionExpressions(db, revisionId);
  return {
    ...revision,
    expressions,
    review: revisions.reviewSummary(db, revisionId),
  };
}

function updateReviewStates(db, revisionId, payload = {}) {
  const updates = Array.isArray(payload.updates) ? payload.updates : [];
  if (!updates.length || updates.length > 100) {
    throw textbookError('TEXTBOOK_REVIEW_BATCH_INVALID', 400);
  }
  const expressionIds = updates.map((update) => Number(update.expressionId || 0));
  if (expressionIds.some((id) => !id) || new Set(expressionIds).size !== expressionIds.length) {
    throw textbookError('TEXTBOOK_REVIEW_BATCH_INVALID', 400);
  }
  for (const update of updates) {
    if (!REVIEW_STATES.has(String(update.status || ''))) {
      throw textbookError('TEXTBOOK_REVIEW_STATUS_INVALID', 400);
    }
  }
  const timestamp = nowIso();
  return db.transaction(() => {
    const revision = revisions.getRevisionReviewLock(db, revisionId);
    if (!revision) throw textbookError('TEXTBOOK_REVISION_NOT_FOUND', 404);
    if (revision.status !== 'draft') throw textbookError('TEXTBOOK_REVIEW_REVISION_LOCKED', 409);
    ensureReviewStates(db, revision.track_id, revision.id, timestamp);
    const currentRows = updates.map((update) => {
      const current = revisions.getReviewState(db, revisionId, update.expressionId);
      if (!current) throw textbookError('TEXTBOOK_EXPRESSION_NOT_FOUND', 404);
      if (update.expressionRevisionId !== undefined
        && Number(update.expressionRevisionId) !== Number(current.expression_revision_id)) {
        throw textbookError('TEXTBOOK_REVISION_CONFLICT', 409);
      }
      return current;
    });
    return updates.map((update, index) => {
      const current = currentRows[index];
      const status = String(update.status);
      revisions.updateReviewState(db, current.id, {
        status,
        reasonCode: update.reasonCode || null,
        reviewer: status === 'confirmed' ? String(update.reviewer || 'local-user') : null,
        confirmedAt: status === 'confirmed' ? timestamp : null,
        timestamp,
      });
      return revisions.getReviewStateById(db, current.id);
    });
  })();
}

function updateReviewState(db, revisionId, expressionId, payload = {}) {
  return updateReviewStates(db, revisionId, {
    updates: [{ ...payload, expressionId }],
  })[0];
}

function normalizePatch(changes = {}) {
  const patch = {};
  for (const [publicName, columnName] of Object.entries(EDITABLE_FIELDS)) {
    if (Object.hasOwn(changes, publicName)) patch[columnName] = changes[publicName];
  }
  return patch;
}

function copyOnWriteRevision(db, revisionId, payload = {}) {
  const timestamp = nowIso();
  return db.transaction(() => {
    const base = revisions.getRevisionWithTrack(db, revisionId);
    if (!base) throw textbookError('TEXTBOOK_REVISION_NOT_FOUND', 404);
    const expectedId = Number(payload.expectedRevisionId || revisionId);
    const activeRevisionId = Number(base.pending_revision_id || base.current_revision_id || 0);
    if (expectedId !== Number(base.id) || activeRevisionId !== Number(base.id)) {
      throw textbookError('TEXTBOOK_REVISION_CONFLICT', 409, {
        expectedRevisionId: expectedId,
        actualRevisionId: activeRevisionId,
      });
    }
    const expressionId = Number(payload.expressionId || 0);
    const patch = normalizePatch(payload.changes);
    if (!expressionId || !Object.keys(patch).length) {
      throw textbookError('TEXTBOOK_PATCH_INVALID', 400);
    }
    const expressions = revisions.listRevisionExpressions(db, base.id);
    if (!expressions.some((row) => Number(row.expression_id) === expressionId)) {
      throw textbookError('TEXTBOOK_EXPRESSION_NOT_FOUND', 404);
    }
    ensureReviewStates(db, base.track_id, base.id, timestamp);
    const priorReviews = new Map(
      revisions.listReviewStates(db, base.id).map((row) => [Number(row.expression_id), row])
    );
    const nextRows = expressions.map((row) => {
      if (Number(row.expression_id) !== expressionId) return { ...row, modified: false };
      const next = { ...row, ...patch, modified: true };
      const provenance = JSON.parse(next.provenance_json || '{}');
      next.provenance_json = JSON.stringify({
        ...provenance,
        userEdited: Object.keys(patch),
      });
      const hashes = applyAffectedExpressionHashes(next, new Set(Object.keys(patch)));
      next.en_unit_hash = hashes.en;
      next.ja_unit_hash = hashes.ja;
      return next;
    });
    const contentHash = sha256(stableJson(nextRows.map((row) => ({
      expressionId: row.expression_id,
      en: row.en_unit_hash,
      ja: row.ja_unit_hash,
      lifecycle: row.lifecycle,
    }))));
    const revisionNumber = revisions.nextRevisionNumber(db, base.track_id);
    const nextRevisionId = revisions.insertTrackRevision(db, {
      trackId: base.track_id,
      revisionNumber,
      parentRevisionId: base.id,
      status: 'draft',
      origin: 'user-edit',
      manifestSchemaVersion: null,
      manifestRelativePath: null,
      manifestHash: null,
      sourceFingerprint: null,
      contentHash,
      projectionHash: contentHash,
      expressionCount: nextRows.length,
      skillName: base.skill_name,
      skillVersion: base.skill_version,
      skillInputSummaryJson: base.skill_input_summary_json,
      changeSummaryJson: JSON.stringify({ expressionId, fields: Object.keys(patch) }),
      timestamp,
    });
    revisions.copyRevisionAssets(db, base.id, nextRevisionId);
    for (const row of nextRows) {
      const nextExpressionRevisionId = revisions.insertExpressionRevision(db, {
        revisionId: nextRevisionId,
        expressionId: row.expression_id,
        displayOrdinal: row.display_ordinal,
        officialEnText: row.official_en_text,
        officialJaText: row.official_ja_text,
        zhCueText: row.zh_cue_text,
        jaRubyHtml: row.ja_ruby_html,
        phraseAnalysisJson: row.phrase_analysis_json,
        grammarPointsJson: row.grammar_points_json,
        confidenceJson: row.confidence_json,
        sourceSpansJson: row.source_spans_json,
        provenanceJson: row.provenance_json,
        editorNote: row.editor_note,
        enUnitHash: row.en_unit_hash,
        jaUnitHash: row.ja_unit_hash,
        timestamp,
      });
      const prior = priorReviews.get(Number(row.expression_id));
      const status = row.modified ? 'needs_attention' : prior?.status || 'pending';
      revisions.insertReviewState(db, {
        trackId: base.track_id,
        revisionId: nextRevisionId,
        expressionId: row.expression_id,
        expressionRevisionId: nextExpressionRevisionId,
        status,
        reasonCode: row.modified ? 'user-edit' : prior?.reason_code || null,
        reviewer: status === 'confirmed' ? prior?.reviewer || 'local-user' : null,
        confirmedAt: status === 'confirmed' ? prior?.confirmed_at_utc || timestamp : null,
        timestamp,
      });
    }
    revisions.setTrackPendingRevision(db, base.track_id, nextRevisionId, timestamp);
    return {
      trackId: Number(base.track_id),
      revisionId: nextRevisionId,
      revisionNumber,
      modifiedExpressionId: expressionId,
      contentHash,
    };
  })();
}

module.exports = {
  copyOnWriteRevision,
  ensureReviewStates,
  getRevision,
  updateReviewState,
  updateReviewStates,
};
