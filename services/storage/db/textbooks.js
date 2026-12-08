'use strict';

// SQL for textbook courses, tracks, assets, the published Track projection and
// selection derivations. Import, verification, publish and derivation rules
// live in services/textbooks/application/ and call these statements inside
// their own transactions.

function nowIso() {
  return new Date().toISOString();
}

// ---- Courses, tracks and assets ----

function listCourses(db, includeTracks = false) {
  const courses = db.prepare(`
    SELECT c.*,
      COUNT(t.id) AS track_count,
      SUM(CASE WHEN t.status = 'published' THEN 1 ELSE 0 END) AS published_track_count
    FROM textbook_courses c
    LEFT JOIN textbook_tracks t ON t.course_id = c.id
    GROUP BY c.id
    ORDER BY c.updated_at_utc DESC, c.id DESC
  `).all();
  if (!includeTracks) return courses;
  const byCourse = new Map(courses.map(course => [course.id, { ...course, tracks: [] }]));
  for (const track of db.prepare(`
    SELECT t.id, t.course_id, t.track_number, t.display_order, t.title, t.status, r.expression_count
    FROM textbook_tracks t
    LEFT JOIN textbook_track_revisions r ON r.id = COALESCE(t.pending_revision_id, t.current_revision_id)
    ORDER BY t.course_id, t.display_order, t.track_number
  `).all()) byCourse.get(track.course_id)?.tracks.push(track);
  return [...byCourse.values()];
}

function getCourse(db, id) {
  const course = db.prepare('SELECT * FROM textbook_courses WHERE id = ?').get(id);
  if (!course) return null;
  const tracks = db.prepare(`
    SELECT t.*, r.expression_count, r.manifest_hash
    FROM textbook_tracks t
    LEFT JOIN textbook_track_revisions r ON r.id = COALESCE(t.pending_revision_id, t.current_revision_id)
    WHERE t.course_id = ?
    ORDER BY t.display_order, t.track_number
  `).all(course.id);
  return { ...course, tracks };
}

function getTrack(db, id) {
  const track = db.prepare(`
    SELECT t.*, c.course_key, c.title AS course_title,
      (SELECT op.id FROM textbook_operations op WHERE op.track_id = t.id AND op.status IN ('queued', 'running') ORDER BY op.id DESC LIMIT 1) AS active_operation_id,
      r.id AS revision_id, r.revision_number, r.status AS revision_status,
      r.expression_count, r.manifest_hash, r.source_fingerprint, r.content_hash, r.projection_hash
    FROM textbook_tracks t
    JOIN textbook_courses c ON c.id = t.course_id
    LEFT JOIN textbook_track_revisions r ON r.id = COALESCE(t.pending_revision_id, t.current_revision_id)
    WHERE t.id = ?
  `).get(id);
  if (!track) return null;
  const expressions = track.revision_id ? listExpressionsByRevision(db, track.revision_id) : [];
  return {
    ...track,
    expressions,
    assets: track.revision_id ? listAssetsByRevision(db, track.revision_id) : [],
    tts_audio: track.generation_id ? listTextbookAudio(db, track.generation_id).map((audio) => ({
      id: audio.id,
      generation_id: audio.generation_id,
      language: audio.language,
      text: audio.text,
      filename_suffix: audio.filename_suffix,
      tts_provider: audio.tts_provider,
      tts_model: audio.tts_model,
      tts_voice: audio.tts_voice,
      file_size: audio.file_size,
      format: audio.format,
      status: audio.status,
      error_message: audio.error_message,
      generated_at: audio.generated_at,
      playback_url: `/api/textbooks/audio/${audio.id}/content`,
    })) : [],
  };
}

function listExpressionsByRevision(db, revisionId) {
  return db.prepare(`
    SELECT er.*, e.expression_key, e.lifecycle
    FROM textbook_expression_revisions er
    JOIN textbook_expressions e ON e.id = er.expression_id
    WHERE er.revision_id = ?
    ORDER BY er.display_ordinal
  `).all(revisionId);
}

function listAssetsByRevision(db, revisionId) {
  return db.prepare(`
    SELECT * FROM textbook_track_assets
    WHERE revision_id = ?
    ORDER BY kind, ordinal
  `).all(revisionId);
}

function countUnavailableAssets(db, revisionId) {
  return db.prepare(`
    SELECT COUNT(*) AS count
    FROM textbook_track_assets
    WHERE revision_id = ? AND availability <> 'available'
  `).get(revisionId).count;
}

function searchExpressions(db, query, limit = 20) {
  return db.prepare(`
    SELECT er.id, e.expression_key, er.display_ordinal,
      er.official_en_text, er.official_ja_text, er.zh_cue_text,
      snippet(textbook_expressions_fts, 0, '<mark>', '</mark>', '...', 20) AS snippet,
      tr.id AS track_id, tr.track_number, tr.title AS track_title,
      c.course_key, c.title AS course_title
    FROM textbook_expressions_fts
    JOIN textbook_expression_revisions er ON er.id = textbook_expressions_fts.rowid
    JOIN textbook_expressions e ON e.id = er.expression_id
    JOIN textbook_track_revisions rev ON rev.id = er.revision_id
    JOIN textbook_tracks tr ON tr.id = rev.track_id
    JOIN textbook_courses c ON c.id = tr.course_id
    WHERE textbook_expressions_fts MATCH @query
      AND rev.id = COALESCE(tr.pending_revision_id, tr.current_revision_id)
    ORDER BY rank
    LIMIT @limit
  `).all({ query, limit });
}

function getAsset(db, id) {
  return db.prepare(`
    SELECT a.*, r.track_id, t.course_id
    FROM textbook_track_assets a
    JOIN textbook_track_revisions r ON r.id = a.revision_id
    JOIN textbook_tracks t ON t.id = r.track_id
    WHERE a.id = ?
  `).get(id);
}

function markAssetAvailability(db, id, availability) {
  return db.prepare(`
    UPDATE textbook_track_assets
    SET availability = ?, verified_at_utc = ?
    WHERE id = ?
  `).run(availability, nowIso(), id);
}

// ---- Draft import ----

function findRevisionBySourceFingerprint(db, sourceFingerprint) {
  return db.prepare(`
    SELECT r.id AS revision_id, r.track_id, r.manifest_hash, t.course_id, t.track_number
    FROM textbook_track_revisions r
    JOIN textbook_tracks t ON t.id = r.track_id
    WHERE r.source_fingerprint = ?
  `).get(sourceFingerprint);
}

function upsertCourse(db, { courseKey, title, sourceNotice, timestamp }) {
  const courseResult = db.prepare(`
    INSERT INTO textbook_courses(course_key, title, source_notice, status, created_at_utc, updated_at_utc)
    VALUES (@courseKey, @title, @sourceNotice, 'active', @timestamp, @timestamp)
    ON CONFLICT(course_key) DO UPDATE SET
      title = excluded.title,
      source_notice = excluded.source_notice,
      updated_at_utc = excluded.updated_at_utc
  `).run({ courseKey, title, sourceNotice, timestamp });
  const course = db.prepare('SELECT id FROM textbook_courses WHERE course_key = ?').get(courseKey);
  return Number(course?.id || courseResult.lastInsertRowid);
}

function upsertTrack(db, { courseId, trackNumber, displayOrder, title, status, timestamp }) {
  db.prepare(`
    INSERT INTO textbook_tracks(course_id, track_number, display_order, title, status, created_at_utc, updated_at_utc)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(course_id, track_number) DO UPDATE SET
      title = excluded.title,
      updated_at_utc = excluded.updated_at_utc
  `).run(courseId, trackNumber, displayOrder, title, status, timestamp, timestamp);
  const track = db.prepare(`
    SELECT id FROM textbook_tracks WHERE course_id = ? AND track_number = ?
  `).get(courseId, trackNumber);
  return Number(track.id);
}

function findRevisionWithManifest(db, trackId, revisionNumber, manifestHash) {
  return db.prepare(`
    SELECT id FROM textbook_track_revisions
    WHERE track_id = ? AND revision_number = ? AND manifest_hash = ?
  `).get(trackId, revisionNumber, manifestHash);
}

function findRevisionWithOtherManifest(db, trackId, revisionNumber, manifestHash) {
  return db.prepare(`
    SELECT id FROM textbook_track_revisions
    WHERE track_id = ? AND revision_number = ? AND manifest_hash <> ?
  `).get(trackId, revisionNumber, manifestHash);
}

function insertAssets(db, revisionId, assets, { availability, timestamp }) {
  const insertAsset = db.prepare(`
    INSERT INTO textbook_track_assets(
      revision_id, asset_key, kind, ordinal, relative_path, sha256, byte_size,
      mime_type, duration_ms, availability, observed_mtime_ms, verified_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
  `);
  for (const asset of assets) {
    insertAsset.run(
      revisionId,
      asset.assetKey,
      asset.kind,
      asset.ordinal,
      asset.relativePath,
      asset.sha256,
      asset.byteSize,
      asset.mimeType,
      asset.durationMs,
      availability,
      timestamp
    );
  }
}

// Returns the id of the track's expression with this key, creating it if new.
function upsertExpression(db, { trackId, expressionKey, lifecycle, createdRevisionId, timestamp }) {
  const inserted = db.prepare(`
    INSERT INTO textbook_expressions(
      track_id, expression_key, lifecycle, created_revision_id, created_at_utc, updated_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(track_id, expression_key) DO UPDATE SET
      updated_at_utc = excluded.updated_at_utc
    RETURNING id
  `).get(trackId, expressionKey, lifecycle, createdRevisionId, timestamp, timestamp);
  return Number(inserted?.id || db.prepare(`
    SELECT id FROM textbook_expressions WHERE track_id = ? AND expression_key = ?
  `).get(trackId, expressionKey).id);
}

function setTrackRevisionStatus(db, trackId, { pendingRevisionId, status, timestamp }) {
  db.prepare('UPDATE textbook_tracks SET pending_revision_id = ?, status = ?, updated_at_utc = ? WHERE id = ?')
    .run(pendingRevisionId, status, timestamp, trackId);
}

// ---- Verification ----

function getRevisionWithTrackStatus(db, revisionId) {
  return db.prepare(`
    SELECT r.*, t.status AS track_status
    FROM textbook_track_revisions r
    JOIN textbook_tracks t ON t.id = r.track_id
    WHERE r.id = ?
  `).get(revisionId);
}

function markRevisionVerified(db, revisionId, timestamp) {
  db.prepare(`
    UPDATE textbook_track_revisions
    SET status = 'verified', verified_at_utc = COALESCE(verified_at_utc, ?)
    WHERE id = ?
  `).run(timestamp, revisionId);
}

function markTrackVerified(db, trackId, revisionId, timestamp) {
  db.prepare(`
    UPDATE textbook_tracks
    SET status = 'verified',
      current_revision_id = ?,
      pending_revision_id = NULL,
      updated_at_utc = ?
    WHERE id = ?
  `).run(revisionId, timestamp, trackId);
}

// ---- Learning plan values the publish preview and confirmation read ----

function getPlanRevision(db) {
  return db.prepare('SELECT revision FROM learning_plans WHERE id = 1').get() || null;
}

function getPlanDailyNewLimit(db) {
  return db.prepare('SELECT daily_new_limit FROM learning_plans WHERE id = 1').get();
}

function getPlanPreview(db) {
  return db.prepare('SELECT revision, daily_new_limit, scope_json FROM learning_plans WHERE id = 1').get() || null;
}

// ---- Published Track projection ----

function updateTrackGeneration(db, generationId, generation) {
  db.prepare(`
    UPDATE generations SET
      phrase=@phrase, phrase_language=@phrase_language, card_type=@card_type,
      source_mode=@source_mode, llm_provider=@llm_provider, llm_model=@llm_model,
      folder_name=@folder_name, base_filename=@base_filename,
      md_file_path=@md_file_path, html_file_path=@html_file_path, meta_file_path=@meta_file_path,
      markdown_content=@markdown_content, content_hash=@content_hash,
      en_translation=@en_translation, ja_translation=@ja_translation, zh_translation=@zh_translation,
      generation_date=@generation_date, updated_at=CURRENT_TIMESTAMP
    WHERE id=@generationId AND card_type='textbook_track'
  `).run({ ...generation, generationId });
}

function insertTrackGeneration(db, generation) {
  return Number(db.prepare(`
    INSERT INTO generations(
      phrase, phrase_language, card_type, source_mode, llm_provider, llm_model,
      folder_name, base_filename, md_file_path, html_file_path, meta_file_path,
      markdown_content, content_hash, en_translation, ja_translation, zh_translation,
      generation_date, request_id
    ) VALUES (
      @phrase, @phrase_language, @card_type, @source_mode, @llm_provider, @llm_model,
      @folder_name, @base_filename, @md_file_path, @html_file_path, @meta_file_path,
      @markdown_content, @content_hash, @en_translation, @ja_translation, @zh_translation,
      @generation_date, @request_id
    )
  `).run(generation).lastInsertRowid);
}

// A projection is not an LLM generation; its metrics row only records where it came from.
function insertTrackGenerationMetrics(db, generationId, metadataJson) {
  db.prepare(`
    INSERT INTO observability_metrics(
      generation_id, tokens_input, tokens_output, tokens_total, tokens_cached,
      cost_input, cost_output, cost_total, cost_currency,
      performance_total_ms, performance_phases, quality_score, quality_checks,
      quality_dimensions, quality_warnings, prompt_full, prompt_parsed,
      llm_output, llm_finish_reason, metadata
    ) VALUES (?, 0, 0, 0, 0, 0, 0, 0, 'USD', 0, '{}', 100, '[]', '{}', '[]', '', '{}', '', 'textbook-import', ?)
  `).run(generationId, metadataJson);
}

function upsertSourceAdmission(db, admission) {
  db.prepare(`
    INSERT INTO learning_source_admissions(
      generation_id, status, content_hash, reasons_json, decision_version, state_version,
      dp_state_hash, materialization_disposition, identity_anchor_generation_id,
      admission_source, evaluated_at_utc, created_at_utc, updated_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(generation_id) DO UPDATE SET
      status=excluded.status, content_hash=excluded.content_hash, reasons_json=excluded.reasons_json,
      decision_version=excluded.decision_version, state_version=excluded.state_version,
      materialization_disposition=excluded.materialization_disposition, identity_anchor_generation_id=excluded.identity_anchor_generation_id,
      admission_source=excluded.admission_source, evaluated_at_utc=excluded.evaluated_at_utc, updated_at_utc=excluded.updated_at_utc
  `).run(
    admission.generationId,
    admission.status,
    admission.contentHash,
    admission.reasonsJson,
    admission.decisionVersion,
    admission.stateVersion,
    admission.materializationDisposition,
    admission.generationId,
    admission.admissionSource,
    admission.timestamp,
    admission.timestamp,
    admission.timestamp
  );
}

function listStudyItemsBySource(db, generationId) {
  return db.prepare(`
    SELECT * FROM study_items WHERE source_generation_id = ?
  `).all(generationId);
}

// Inserts or reactivates a Study Item; its content revision advances only when
// the content hash or unit kind changed.
function upsertStudyItems(db, generationId, units, timestamp) {
  const upsertItem = db.prepare(`
    INSERT INTO study_items(
      generation_id, source_generation_id, unit_key, unit_kind, unit_locator_json,
      content_hash, content_revision, lifecycle, created_at_utc, updated_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, 1, 'active', ?, ?)
    ON CONFLICT(source_generation_id, unit_key) DO UPDATE SET
      generation_id=excluded.generation_id,
      unit_kind=excluded.unit_kind,
      unit_locator_json=excluded.unit_locator_json,
      content_revision=study_items.content_revision + CASE
        WHEN study_items.content_hash <> excluded.content_hash
          OR study_items.unit_kind <> excluded.unit_kind THEN 1 ELSE 0 END,
      content_hash=excluded.content_hash,
      lifecycle='active',
      lifecycle_reason=NULL,
      updated_at_utc=excluded.updated_at_utc
  `);
  for (const unit of units) {
    upsertItem.run(generationId, generationId, unit.unitKey, unit.unitKind, unit.locatorJson, unit.contentHash, timestamp, timestamp);
  }
}

function archiveStudyItem(db, itemId, reason, timestamp) {
  db.prepare(`
    UPDATE study_items SET lifecycle='archived', lifecycle_reason=?, updated_at_utc=?
    WHERE id=?
  `).run(reason, timestamp, itemId);
}

function markRevisionPublished(db, revisionId, timestamp) {
  db.prepare(`
    UPDATE textbook_track_revisions SET status='published', verified_at_utc=COALESCE(verified_at_utc, ?) WHERE id=?
  `).run(timestamp, revisionId);
}

function markTrackPublished(db, { trackId, generationId, revisionId, timestamp }) {
  db.prepare(`
    UPDATE textbook_tracks SET status='published', generation_id=?, published_at_utc=COALESCE(published_at_utc, ?),
      current_revision_id=?, pending_revision_id=NULL, updated_at_utc=?
    WHERE id=?
  `).run(generationId, timestamp, revisionId, timestamp, trackId);
}

function listStudyItemSyncStates(db, generationId) {
  return db.prepare(`
    SELECT id, content_revision, content_hash, lifecycle
    FROM study_items WHERE source_generation_id = ? ORDER BY id
  `).all(generationId);
}

// Active graph Evidence that still points at expressions this Track retired.
function listRetiredExpressionEvidence(db, trackId) {
  return db.prepare(`
    SELECT DISTINCT evidence.source_ref_id, evidence.source_revision,
      evidence.language, evidence.source_content_hash
    FROM kg_evidence evidence
    JOIN textbook_expressions expression ON expression.id = evidence.source_ref_id
    WHERE evidence.source_kind = 'textbook_expression'
      AND evidence.lifecycle = 'active'
      AND expression.track_id = ?
      AND expression.lifecycle = 'retired'
  `).all(trackId);
}

// ---- Per-expression TTS audio of a published Track ----

function listTextbookAudio(db, generationId) {
  return db.prepare(`
    SELECT id, generation_id, language, text, filename_suffix, file_path,
      tts_provider, tts_model, tts_voice, file_size, format, status, error_message,
      created_at, generated_at
    FROM audio_files
    WHERE generation_id = ?
    ORDER BY filename_suffix
  `).all(Number(generationId || 0));
}

function getTrackGeneration(db, generationId) {
  return db.prepare(`
    SELECT id FROM generations WHERE id = ? AND card_type = 'textbook_track'
  `).get(Number(generationId || 0));
}

function upsertAudioFiles(db, generationId, rows) {
  const statement = db.prepare(`
    INSERT INTO audio_files(
      generation_id, language, text, filename_suffix, file_path,
      tts_provider, tts_model, tts_voice, file_size, format,
      status, error_message, generated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(generation_id, filename_suffix) DO UPDATE SET
      language=excluded.language,
      text=excluded.text,
      file_path=excluded.file_path,
      tts_provider=excluded.tts_provider,
      tts_model=excluded.tts_model,
      tts_voice=excluded.tts_voice,
      file_size=excluded.file_size,
      format=excluded.format,
      status=excluded.status,
      error_message=excluded.error_message,
      generated_at=excluded.generated_at
  `);
  for (const row of rows) {
    statement.run(
      Number(generationId),
      row.language,
      row.text,
      row.filenameSuffix,
      row.filePath,
      row.ttsProvider,
      row.ttsModel,
      row.ttsVoice,
      row.fileSize,
      row.format,
      row.status,
      row.errorMessage,
      row.generatedAt
    );
  }
}

function getTextbookAudioFile(db, audioFileId) {
  return db.prepare(`
    SELECT af.*
    FROM audio_files af
    JOIN generations g ON g.id = af.generation_id AND g.card_type = 'textbook_track'
    WHERE af.id = ?
    LIMIT 1
  `).get(Number(audioFileId || 0)) || null;
}

// ---- Selection derivations ----

function getCurrentExpressionRevision(db, expressionId) {
  return db.prepare(`
    SELECT er.*, e.expression_key, e.lifecycle,
      tr.id AS track_id, tr.track_number, tr.title AS track_title, tr.status AS track_status,
      c.course_key, c.title AS course_title
    FROM textbook_expression_revisions er
    JOIN textbook_expressions e ON e.id = er.expression_id
    JOIN textbook_track_revisions rev ON rev.id = er.revision_id
    JOIN textbook_tracks tr ON tr.id = rev.track_id AND tr.current_revision_id = rev.id
    JOIN textbook_courses c ON c.id = tr.course_id
    WHERE er.expression_id = ?
    LIMIT 1
  `).get(Number(expressionId || 0)) || null;
}

function findDerivation(db, expressionId, selectionHash, targetCardType) {
  return db.prepare(`
    SELECT * FROM textbook_card_derivations
    WHERE expression_id = ? AND selection_hash = ? AND target_card_type = ?
    LIMIT 1
  `).get(expressionId, selectionHash, targetCardType) || null;
}

// A repeated selection refreshes its request but keeps a running or completed status.
function upsertDerivation(db, derivation) {
  db.prepare(`
    INSERT INTO textbook_card_derivations(
      expression_id, source_expression_revision_id, selection_language,
      selection_text, selection_hash, target_card_type, status,
      request_context_json, created_at_utc, updated_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(expression_id, selection_hash, target_card_type) DO UPDATE SET
      source_expression_revision_id=excluded.source_expression_revision_id,
      selection_language=excluded.selection_language,
      selection_text=excluded.selection_text,
      request_context_json=excluded.request_context_json,
      status=CASE
        WHEN textbook_card_derivations.status IN ('completed', 'running') THEN textbook_card_derivations.status
        ELSE excluded.status
      END,
      updated_at_utc=excluded.updated_at_utc
  `).run(
    derivation.expressionId,
    derivation.sourceExpressionRevisionId,
    derivation.selectionLanguage,
    derivation.selectionText,
    derivation.selectionHash,
    derivation.targetCardType,
    derivation.status,
    derivation.requestContextJson,
    derivation.timestamp,
    derivation.timestamp
  );
}

// Returns how many rows changed.
function setDerivationJob(db, derivationId, { jobId, status, timestamp }) {
  return db.prepare(`
    UPDATE textbook_card_derivations
    SET target_job_id = ?, status = ?, updated_at_utc = ?
    WHERE id = ?
  `).run(Number(jobId || 0), status, timestamp, Number(derivationId || 0)).changes;
}

function getDerivation(db, derivationId) {
  return db.prepare('SELECT * FROM textbook_card_derivations WHERE id = ?').get(Number(derivationId || 0));
}

// Mirrors a linked generation job's progress onto its derivation. Called by the
// generation job service whenever a job changes state.
function syncDerivationJobStatus(db, jobId) {
  const numericJobId = Number(jobId || 0);
  if (!numericJobId) return null;
  const row = db.prepare(`
    SELECT d.*, j.status AS job_status, j.result_generation_id
    FROM textbook_card_derivations d
    JOIN generation_jobs j ON j.id = d.target_job_id
    WHERE d.target_job_id = ?
    LIMIT 1
  `).get(numericJobId);
  if (!row) return null;

  let status = row.status;
  let targetGenerationId = row.target_generation_id ? Number(row.target_generation_id) : null;
  if (row.job_status === 'success' && row.result_generation_id) {
    status = 'completed';
    targetGenerationId = Number(row.result_generation_id);
  } else if (row.job_status === 'failed' || row.job_status === 'cancelled') {
    status = 'failed';
    targetGenerationId = null;
  } else if (row.job_status === 'queued' || row.job_status === 'running') {
    status = 'running';
    targetGenerationId = null;
  }

  db.prepare(`
    UPDATE textbook_card_derivations
    SET status = ?, target_generation_id = ?, updated_at_utc = ?
    WHERE id = ?
  `).run(status, targetGenerationId, nowIso(), row.id);
  return db.prepare('SELECT * FROM textbook_card_derivations WHERE id = ?').get(row.id);
}

module.exports = {
  archiveStudyItem,
  countUnavailableAssets,
  findDerivation,
  findRevisionBySourceFingerprint,
  findRevisionWithManifest,
  findRevisionWithOtherManifest,
  getAsset,
  getCourse,
  getCurrentExpressionRevision,
  getDerivation,
  getPlanDailyNewLimit,
  getPlanPreview,
  getPlanRevision,
  getRevisionWithTrackStatus,
  getTextbookAudioFile,
  getTrack,
  getTrackGeneration,
  insertAssets,
  insertTrackGeneration,
  insertTrackGenerationMetrics,
  listCourses,
  listRetiredExpressionEvidence,
  listStudyItemSyncStates,
  listStudyItemsBySource,
  listTextbookAudio,
  markAssetAvailability,
  markRevisionPublished,
  markRevisionVerified,
  markTrackPublished,
  markTrackVerified,
  searchExpressions,
  setDerivationJob,
  setTrackRevisionStatus,
  syncDerivationJobStatus,
  updateTrackGeneration,
  upsertAudioFiles,
  upsertCourse,
  upsertDerivation,
  upsertExpression,
  upsertSourceAdmission,
  upsertStudyItems,
  upsertTrack,
};
