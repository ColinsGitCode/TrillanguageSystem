'use strict';

// Track lifecycle: draft import, human verification, publish preview, publish,
// and the per-expression TTS rows of a published Track. Publishing writes the
// hidden textbook_track generation, its manual learning admission, the
// textbook_en/ja Study Items, the Track status and the graph sync jobs in one
// transaction, so a failure anywhere leaves none of them behind.

const textbooks = require('../../storage/db/textbooks');
const revisions = require('../../storage/db/textbookWorkflow');
const { enqueueJob: enqueueKgSourceSyncJob } = require('../../storage/db/kgSourceSyncJobs');
const { textbookError } = require('../textbookErrors');
const { ensureReviewStates } = require('./reviewCommands');
const { nowIso, stableJson } = require('../domain/textbookHashing');
const {
  buildProjectionMarkdown,
  projectionPaths,
  rubyHtml,
  textbookLocator,
} = require('../domain/textbookProjection');

const TEXTBOOK_DECISION_VERSION = 'textbook-publish-v1';
const TEXTBOOK_STATE_VERSION = 'textbook-admission-v1';

function json(value) {
  return JSON.stringify(value ?? {});
}

function assetRows(manifest) {
  return manifest.assets.map((asset) => ({
    assetKey: asset.assetKey,
    kind: asset.kind,
    ordinal: asset.ordinal,
    relativePath: asset.relativePath,
    sha256: asset.sha256,
    byteSize: asset.byteSize,
    mimeType: asset.mimeType,
    durationMs: asset.durationMs ?? null,
  }));
}

// Imports a validated Manifest as a draft revision. Importing the same
// Manifest again returns the existing Track; a different Manifest for the same
// source images or the same revision number is a conflict.
function importDraft(db, { manifest, manifestRelativePath, manifestHash }) {
  const timestamp = nowIso();
  const txn = db.transaction(() => {
    const existingByFingerprint = textbooks.findRevisionBySourceFingerprint(db, manifest.integrity.sourceFingerprint);
    if (existingByFingerprint) {
      if (existingByFingerprint.manifest_hash === manifestHash) {
        return textbooks.getTrack(db, existingByFingerprint.track_id);
      }
      throw textbookError('TEXTBOOK_IMPORT_SOURCE_CONFLICT', 409);
    }

    const courseId = textbooks.upsertCourse(db, {
      courseKey: manifest.course.key,
      title: manifest.course.title,
      sourceNotice: manifest.course.sourceNotice || null,
      timestamp,
    });
    const trackId = textbooks.upsertTrack(db, {
      courseId,
      trackNumber: manifest.track.number,
      displayOrder: manifest.track.displayOrder || manifest.track.number,
      title: manifest.track.title,
      status: 'draft',
      timestamp,
    });

    const sameRevision = textbooks.findRevisionWithManifest(db, trackId, manifest.revision.number, manifestHash);
    if (sameRevision) {
      revisions.setTrackPendingRevision(db, trackId, sameRevision.id, timestamp);
      return textbooks.getTrack(db, trackId);
    }

    const conflict = textbooks.findRevisionWithOtherManifest(db, trackId, manifest.revision.number, manifestHash);
    if (conflict) throw textbookError('TEXTBOOK_IMPORT_REVISION_CONFLICT', 409);

    const revisionId = revisions.insertTrackRevision(db, {
      trackId,
      revisionNumber: manifest.revision.number,
      parentRevisionId: null,
      status: 'draft',
      origin: 'import',
      manifestSchemaVersion: manifest.schemaVersion,
      manifestRelativePath,
      manifestHash,
      sourceFingerprint: manifest.integrity.sourceFingerprint,
      contentHash: manifest.integrity.contentHash,
      projectionHash: manifest.integrity.contentHash,
      expressionCount: manifest.expressions.length,
      skillName: manifest.import.skillName,
      skillVersion: manifest.import.skillVersion,
      skillInputSummaryJson: json(manifest.import.inputSummary),
      changeSummaryJson: json({ imported: true }),
      timestamp,
    });

    textbooks.insertAssets(db, revisionId, assetRows(manifest), { availability: 'available', timestamp });

    for (const expression of manifest.expressions) {
      const expressionId = textbooks.upsertExpression(db, {
        trackId,
        expressionKey: expression.key,
        lifecycle: 'active',
        createdRevisionId: revisionId,
        timestamp,
      });
      revisions.insertExpressionRevision(db, {
        revisionId,
        expressionId,
        displayOrdinal: expression.ordinal,
        officialEnText: expression.official.en.text,
        officialJaText: expression.official.ja.text,
        zhCueText: expression.derived.zhCue,
        jaRubyHtml: rubyHtml(expression.derived.rubySegments),
        phraseAnalysisJson: json(expression.derived.analysis?.phrases || []),
        grammarPointsJson: json(expression.derived.analysis?.grammar || []),
        confidenceJson: json(expression.confidence),
        sourceSpansJson: json([
          expression.official.en.sourceSpan,
          expression.official.ja.sourceSpan,
        ]),
        provenanceJson: json({
          official: { en: 'source-image', ja: 'source-image' },
          derived: { zhCue: 'ai-derived', ruby: 'ai-derived', analysis: 'ai-derived' },
        }),
        editorNote: expression.editorNote || null,
        enUnitHash: expression.unitHashes.en,
        jaUnitHash: expression.unitHashes.ja,
        timestamp,
      });
    }

    ensureReviewStates(db, trackId, revisionId, timestamp);

    textbooks.setTrackRevisionStatus(db, trackId, { pendingRevisionId: revisionId, status: 'draft', timestamp });
    return textbooks.getTrack(db, trackId);
  });
  return txn();
}

// A revision becomes the Track's verified current revision only when its
// official media is available and a person confirmed every expression.
function verifyRevision(db, revisionId, { expectedTrackStatus } = {}) {
  const timestamp = nowIso();
  const txn = db.transaction(() => {
    const revision = textbooks.getRevisionWithTrackStatus(db, revisionId);
    if (!revision) throw textbookError('TEXTBOOK_REVISION_NOT_FOUND', 404);
    if (expectedTrackStatus && revision.track_status !== expectedTrackStatus) {
      throw textbookError('TEXTBOOK_REVISION_CONFLICT', 409);
    }
    if (!['draft', 'verified'].includes(revision.status)) {
      throw textbookError('TEXTBOOK_REVISION_CONFLICT', 409);
    }
    if (textbooks.countUnavailableAssets(db, revisionId) > 0) throw textbookError('TEXTBOOK_MEDIA_NOT_FOUND', 409);
    ensureReviewStates(db, revision.track_id, revisionId, timestamp);
    const reviews = revisions.reviewSummary(db, revisionId);
    if (reviews.total === 0 || reviews.confirmed !== reviews.total) {
      throw textbookError('TEXTBOOK_REVIEW_INCOMPLETE', 409, {
        total: reviews.total,
        confirmed: reviews.confirmed,
        needsAttention: reviews.needsAttention,
        pending: reviews.pending,
      });
    }

    textbooks.markRevisionVerified(db, revisionId, timestamp);
    textbooks.markTrackVerified(db, revision.track_id, revisionId, timestamp);
    return textbooks.getTrack(db, revision.track_id);
  });
  return txn();
}

function previewPublish(db, trackId) {
  const track = textbooks.getTrack(db, trackId);
  if (!track) throw textbookError('TEXTBOOK_TRACK_NOT_FOUND', 404);
  const activeExpressions = track.expressions.filter((expression) => expression.lifecycle === 'active').length;
  const plan = textbooks.getPlanPreview(db);
  return {
    trackId: Number(track.id),
    status: track.status,
    revision: track.revision_number ? Number(track.revision_number) : null,
    expressionCount: activeExpressions,
    unitCount: activeExpressions * 2,
    planRevision: plan ? Number(plan.revision) : 0,
    dailyNewLimit: plan ? Number(plan.daily_new_limit) : null,
    shortestIntroductionDays: plan && Number(plan.daily_new_limit) > 0
      ? Math.ceil((activeExpressions * 2) / Number(plan.daily_new_limit))
      : null,
  };
}

function publishTrack(db, trackId, {
  expectedTrackRevision,
  confirmUnitCount,
  expectedPlanRevision,
} = {}) {
  const timestamp = nowIso();
  const txn = db.transaction(() => {
    const track = textbooks.getTrack(db, trackId);
    if (!track) throw textbookError('TEXTBOOK_TRACK_NOT_FOUND', 404);
    if (track.status !== 'verified' || track.revision_status !== 'verified') {
      throw textbookError('TEXTBOOK_TRACK_NOT_VERIFIED', 409);
    }
    if (expectedTrackRevision !== undefined && Number(expectedTrackRevision) !== Number(track.revision_number)) {
      throw textbookError('TEXTBOOK_REVISION_CONFLICT', 409);
    }
    if (textbooks.countUnavailableAssets(db, track.revision_id) > 0) throw textbookError('TEXTBOOK_MEDIA_NOT_FOUND', 409);
    const expressions = track.expressions.filter((expression) => expression.lifecycle === 'active');
    const unitCount = expressions.length * 2;
    if (confirmUnitCount !== undefined && Number(confirmUnitCount) !== unitCount) {
      throw textbookError('TEXTBOOK_PUBLISH_CONFIRMATION_MISMATCH', 409, { expected: unitCount, actual: Number(confirmUnitCount) });
    }
    const plan = textbooks.getPlanRevision(db);
    if (expectedPlanRevision !== undefined && plan && Number(expectedPlanRevision) !== Number(plan.revision)) {
      throw textbookError('TEXTBOOK_PLAN_REVISION_CONFLICT', 409, { actualRevision: Number(plan.revision) });
    }

    const projection = projectionPaths(track.course_key, track.track_number, track.revision_number);
    const markdownContent = buildProjectionMarkdown(track, expressions);
    const generationPayload = {
      phrase: track.title,
      phrase_language: 'mixed',
      card_type: 'textbook_track',
      source_mode: 'textbook_import',
      llm_provider: 'textbook',
      llm_model: `import-textbook-track@${track.revision_number}`,
      folder_name: projection.folder,
      base_filename: projection.base,
      md_file_path: projection.md,
      html_file_path: projection.html,
      meta_file_path: projection.meta,
      markdown_content: markdownContent,
      content_hash: track.content_hash,
      en_translation: expressions.map((expression) => expression.official_en_text).join('\n'),
      ja_translation: expressions.map((expression) => expression.official_ja_text).join('\n'),
      zh_translation: expressions.map((expression) => expression.zh_cue_text).join('\n'),
      generation_date: timestamp.slice(0, 10),
      request_id: `textbook:${track.course_key}:track:${String(track.track_number).padStart(2, '0')}`,
    };

    let generationId = track.generation_id ? Number(track.generation_id) : null;
    if (generationId) {
      textbooks.updateTrackGeneration(db, generationId, generationPayload);
    } else {
      generationId = textbooks.insertTrackGeneration(db, generationPayload);
      textbooks.insertTrackGenerationMetrics(db, generationId, json({
        source: 'textbook_publish',
        trackId: Number(track.id),
        revisionId: Number(track.revision_id),
      }));
    }

    textbooks.upsertSourceAdmission(db, {
      generationId,
      status: 'eligible',
      contentHash: track.content_hash,
      reasonsJson: '[]',
      decisionVersion: TEXTBOOK_DECISION_VERSION,
      stateVersion: TEXTBOOK_STATE_VERSION,
      materializationDisposition: 'create-items',
      admissionSource: 'manual',
      timestamp,
    });

    const existingItems = new Map(
      textbooks.listStudyItemsBySource(db, generationId).map((item) => [item.unit_key, item])
    );
    const expectedKeys = new Set();
    const itemActions = { inserted: 0, updated: 0, unchanged: 0, archived: 0 };
    const units = [];
    for (const expression of expressions) {
      for (const direction of ['en', 'ja']) {
        const unitKey = `${expression.expression_key}:${direction}`;
        const unitKind = `textbook_${direction}`;
        const contentHash = direction === 'en' ? expression.en_unit_hash : expression.ja_unit_hash;
        const locatorJson = stableJson(textbookLocator({ track, expression, direction }));
        expectedKeys.add(unitKey);
        const existing = existingItems.get(unitKey);
        units.push({ unitKey, unitKind, locatorJson, contentHash });
        if (!existing) itemActions.inserted += 1;
        else if (existing.content_hash !== contentHash || existing.unit_kind !== unitKind || existing.lifecycle !== 'active') itemActions.updated += 1;
        else itemActions.unchanged += 1;
      }
    }
    textbooks.upsertStudyItems(db, generationId, units, timestamp);
    for (const [unitKey, item] of existingItems) {
      if (!expectedKeys.has(unitKey) && item.lifecycle !== 'archived') {
        textbooks.archiveStudyItem(db, item.id, 'textbook-expression-retired', timestamp);
        itemActions.archived += 1;
      }
    }

    textbooks.markRevisionPublished(db, track.revision_id, timestamp);
    textbooks.markTrackPublished(db, {
      trackId: track.id,
      generationId,
      revisionId: track.revision_id,
      timestamp,
    });

    for (const item of textbooks.listStudyItemSyncStates(db, generationId)) {
      enqueueKgSourceSyncJob(db, {
        operation: item.lifecycle === 'active' ? 'active' : 'absent',
        sourceKind: 'study_item',
        sourceRefId: Number(item.id),
        sourceRevision: Number(item.content_revision),
        sourceContentHash: item.content_hash,
      }, { now: timestamp });
    }
    for (const expression of expressions) {
      for (const language of ['en', 'ja']) {
        enqueueKgSourceSyncJob(db, {
          operation: 'active',
          sourceKind: 'textbook_expression',
          sourceRefId: Number(expression.expression_id),
          sourceRevision: Number(track.revision_number),
          language,
          sourceContentHash: language === 'en' ? expression.en_unit_hash : expression.ja_unit_hash,
        }, { now: timestamp });
      }
    }
    for (const source of textbooks.listRetiredExpressionEvidence(db, track.id)) {
      enqueueKgSourceSyncJob(db, {
        operation: 'absent',
        sourceKind: 'textbook_expression',
        sourceRefId: Number(source.source_ref_id),
        sourceRevision: Number(source.source_revision),
        language: source.language,
        sourceContentHash: source.source_content_hash,
      }, { now: timestamp });
    }

    return {
      track: textbooks.getTrack(db, track.id),
      generationId,
      unitCount,
      itemActions,
      planRevision: plan ? Number(plan.revision) : 0,
      shortestIntroductionDays: null,
    };
  });
  const result = txn();
  const plan = textbooks.getPlanDailyNewLimit(db);
  if (plan && Number(plan.daily_new_limit) > 0) {
    result.shortestIntroductionDays = Math.ceil(result.unitCount / Number(plan.daily_new_limit));
  }
  return result;
}

function upsertAudioFiles(db, generationId, rows = []) {
  if (!textbooks.getTrackGeneration(db, generationId)) throw textbookError('TEXTBOOK_TRACK_NOT_PUBLISHED', 409);
  db.transaction(() => {
    textbooks.upsertAudioFiles(db, generationId, rows.map((row) => ({
      ...row,
      generatedAt: ['generated', 'fallback_generated'].includes(row.status) ? nowIso() : null,
    })));
  })();
  return textbooks.listTextbookAudio(db, generationId);
}

module.exports = {
  importDraft,
  previewPublish,
  publishTrack,
  upsertAudioFiles,
  verifyRevision,
};
