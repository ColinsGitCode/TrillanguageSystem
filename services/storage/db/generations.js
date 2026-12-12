'use strict';

// Generations + errors domain extracted from databaseService.js. Owns the
// generations table (and its observability_metrics + audio_files children via
// transaction insert), plus generation_errors and the FTS-backed search.
// Functions take `db` first; databaseService.js wraps these as class methods.

const { safeJsonParse } = require('./helpers');
const cardTags = require('./cardTags');
const { contentHash } = require('../../../lib/cardContent');
const { enqueueJob: enqueueKgSourceSyncJob } = require('./kgSourceSyncJobs');
const log = require('../../../lib/logger').child({ module: 'svc/db/generations' });
const CARDS_FACTORY_SCOPE = `g.card_type <> 'textbook_track'`;

// The card library searches what it shows: the phrase and the card's own "# "
// title line (a scenario card is listed under its short AI title). It used an
// FTS MATCH, which found whole tokens only (not "团队" inside "团队在共享…", not
// "sist" in "persistence"), matched body text the list never shows, and threw
// a syntax error - a 500 - for ordinary input like "it's" or "hamster-wheel".
// instr() is a plain substring test, so user input needs no escaping; lower()
// makes Latin letters case-insensitive.
function librarySearchClause(alias = '') {
  const titleLine = `substr(${alias}markdown_content, 1, instr(${alias}markdown_content || char(10), char(10)))`;
  return ` AND (instr(lower(${alias}phrase), lower(@search)) > 0 OR instr(lower(${titleLine}), lower(@search)) > 0)`;
}
const CARDS_FACTORY_SCOPE_UNQUALIFIED = `card_type <> 'textbook_track'`;

function insertGeneration(db, data) {
  const transaction = db.transaction((genData, obsData, audioData) => {
    try {
      const genInsert = db.prepare(`
        INSERT INTO generations (
          phrase, phrase_language, card_type, source_mode, llm_provider, llm_model,
          folder_name, base_filename, md_file_path, html_file_path, meta_file_path,
          markdown_content, content_hash, en_translation, ja_translation, zh_translation,
          generation_date, request_id
        ) VALUES (
          @phrase, @phraseLanguage, @cardType, @sourceMode, @llmProvider, @llmModel,
          @folderName, @baseFilename, @mdFilePath, @htmlFilePath, @metaFilePath,
          @markdownContent, @contentHash, @enTranslation, @jaTranslation, @zhTranslation,
          @generationDate, @requestId
        )
      `);

      const persistedContentHash = genData.contentHash || contentHash(genData.markdownContent);
      const genResult = genInsert.run({ ...genData, contentHash: persistedContentHash });
      const generationId = genResult.lastInsertRowid;

      const obsInsert = db.prepare(`
        INSERT INTO observability_metrics (
          generation_id, tokens_input, tokens_output, tokens_total, tokens_cached,
          cost_input, cost_output, cost_total, cost_currency,
          quota_used, quota_limit, quota_remaining, quota_reset_at, quota_percentage,
          performance_total_ms, performance_phases,
          quality_score, quality_checks, quality_dimensions, quality_warnings,
          prompt_full, prompt_parsed, llm_output, llm_finish_reason, metadata
        ) VALUES (
          @generationId, @tokensInput, @tokensOutput, @tokensTotal, @tokensCached,
          @costInput, @costOutput, @costTotal, @costCurrency,
          @quotaUsed, @quotaLimit, @quotaRemaining, @quotaResetAt, @quotaPercentage,
          @performanceTotalMs, @performancePhases,
          @qualityScore, @qualityChecks, @qualityDimensions, @qualityWarnings,
          @promptFull, @promptParsed, @llmOutput, @llmFinishReason, @metadata
        )
      `);

      obsInsert.run({ ...obsData, generationId });

      if (audioData && audioData.length > 0) {
        const audioInsert = db.prepare(`
          INSERT INTO audio_files (
            generation_id, language, text, filename_suffix, file_path,
            tts_provider, tts_model, tts_voice, status
          ) VALUES (
            @generationId, @language, @text, @filenameSuffix, @filePath,
            @ttsProvider, @ttsModel, @ttsVoice, @status
          )
        `);

        for (const audio of audioData) {
          audioInsert.run({ ttsVoice: null, ...audio, generationId });
        }
      }

      for (const tag of data.cardTags || []) {
        cardTags.insertRule(db, { ...tag, generationId });
      }

      if (data.learningAdmission) {
        const admission = data.learningAdmission;
        if (admission.contentHash !== persistedContentHash) {
          throw new Error('learning admission content hash must match generation content hash');
        }
        const timestamp = new Date().toISOString();
        db.prepare(`
          INSERT INTO learning_source_admissions(
            generation_id, status, content_hash, reasons_json, decision_version, state_version,
            dp_state_hash, materialization_disposition, identity_anchor_generation_id,
            admission_source, evaluated_at_utc, created_at_utc, updated_at_utc
          ) VALUES (
            @generationId, @status, @contentHash, @reasonsJson, @decisionVersion, @stateVersion,
            NULL, @disposition, @generationId,
            'online', @timestamp, @timestamp, @timestamp
          )
        `).run({
          generationId,
          status: admission.status,
          contentHash: admission.contentHash,
          reasonsJson: JSON.stringify(admission.reasons || []),
          decisionVersion: admission.decisionVersion,
          stateVersion: admission.stateVersion,
          disposition: admission.disposition,
          timestamp,
        });
        // The caller computes the units (see buildOnlineStudyUnits); storage only
        // writes them inside this transaction.
        const units = admission.studyUnits;
        if (!Array.isArray(units)) {
          throw new Error('learning admission must carry the study units computed by the caller');
        }
        const insertStudyItem = db.prepare(`
          INSERT INTO study_items(
            generation_id, source_generation_id, unit_key, unit_kind, unit_locator_json,
            content_hash, content_revision, lifecycle, created_at_utc, updated_at_utc
          ) VALUES (?, ?, ?, ?, ?, ?, 1, 'active', ?, ?)
        `);
        for (const unit of units) {
          const studyItemId = Number(insertStudyItem.run(
            generationId,
            generationId,
            unit.unitKey,
            unit.unitKind,
            unit.locatorJson,
            persistedContentHash,
            timestamp,
            timestamp
          ).lastInsertRowid);
          enqueueKgSourceSyncJob(db, {
            operation: 'active',
            sourceKind: 'study_item',
            sourceRefId: studyItemId,
            sourceRevision: 1,
            sourceContentHash: persistedContentHash,
          }, { now: timestamp });
        }
      }

      return generationId;
    } catch (error) {
      log.error({ err: error }, 'insert error');
      throw error;
    }
  });

  return transaction(data.generation, data.observability, data.audioFiles || []);
}

function insertError(db, errorData) {
  const stmt = db.prepare(`
    INSERT INTO generation_errors (
      phrase, llm_provider, request_id, error_type, error_message,
      error_stack, prompt, llm_response, validation_errors
    ) VALUES (
      @phrase, @llmProvider, @requestId, @errorType, @errorMessage,
      @errorStack, @prompt, @llmResponse, @validationErrors
    )
  `);

  return stmt.run(errorData);
}

function query(db, { page = 1, limit = 20, provider, cardType, dateFrom, dateTo, search }) {
  let sql = `
    SELECT g.*,
      (SELECT COUNT(*) FROM audio_files WHERE generation_id = g.id AND status = 'generated') as audio_count,
      om.quality_score, om.tokens_total, om.cost_total, om.performance_total_ms
    FROM generations g
    LEFT JOIN observability_metrics om ON g.id = om.generation_id
    WHERE ${CARDS_FACTORY_SCOPE}
  `;

  const params = {};

  if (provider) {
    sql += ` AND g.llm_provider = @provider`;
    params.provider = provider;
  }

  if (cardType) {
    sql += ` AND g.card_type = @cardType`;
    params.cardType = cardType;
  }

  if (dateFrom) {
    sql += ` AND g.generation_date >= @dateFrom`;
    params.dateFrom = dateFrom;
  }

  if (dateTo) {
    sql += ` AND g.generation_date <= @dateTo`;
    params.dateTo = dateTo;
  }

  const librarySearch = String(search || '').trim();
  if (librarySearch) {
    sql += librarySearchClause('g.');
    params.search = librarySearch;
  }

  sql += ` ORDER BY g.created_at DESC LIMIT @limit OFFSET @offset`;
  params.limit = limit;
  params.offset = (page - 1) * limit;

  return db.prepare(sql).all(params);
}

function getTotalCount(db, { provider, cardType, dateFrom, dateTo, search }) {
  let sql = `SELECT COUNT(*) as total FROM generations WHERE ${CARDS_FACTORY_SCOPE_UNQUALIFIED}`;
  const params = {};

  if (provider) { sql += ` AND llm_provider = @provider`; params.provider = provider; }
  if (cardType) { sql += ` AND card_type = @cardType`; params.cardType = cardType; }
  if (dateFrom) { sql += ` AND generation_date >= @dateFrom`; params.dateFrom = dateFrom; }
  if (dateTo) { sql += ` AND generation_date <= @dateTo`; params.dateTo = dateTo; }
  const librarySearch = String(search || '').trim();
  if (librarySearch) {
    sql += librarySearchClause();
    params.search = librarySearch;
  }

  return db.prepare(sql).get(params).total;
}

function getById(db, id, options = {}) {
  const includeTextbook = options.includeTextbook === true;
  const generation = db.prepare(`
    SELECT * FROM generations
    WHERE id = ?
      ${includeTextbook ? '' : "AND card_type <> 'textbook_track'"}
  `).get(id);
  if (!generation) return null;

  const observability = db.prepare(`
    SELECT * FROM observability_metrics WHERE generation_id = ?
  `).get(id);

  const audioFiles = db.prepare(`
    SELECT * FROM audio_files WHERE generation_id = ? ORDER BY filename_suffix
  `).all(id);

  return {
    ...generation,
    observability: observability ? {
      ...observability,
      performance_phases: JSON.parse(observability.performance_phases || '{}'),
      quality_checks: JSON.parse(observability.quality_checks || '[]'),
      quality_dimensions: JSON.parse(observability.quality_dimensions || '{}'),
      quality_warnings: JSON.parse(observability.quality_warnings || '[]'),
      prompt_parsed: JSON.parse(observability.prompt_parsed || '{}'),
      metadata: JSON.parse(observability.metadata || '{}')
    } : null,
    audioFiles
  };
}

function getByFile(db, folderName, baseFilename) {
  const generation = db.prepare(`
    SELECT * FROM generations
    WHERE folder_name = ? AND base_filename = ?
      AND card_type <> 'textbook_track'
    ORDER BY id DESC
    LIMIT 1
  `).get(folderName, baseFilename);

  return generation || null;
}

// A legacy sibling can own the entire bundle even when it has no audio rows.
function retainedRecordFiles(db, folder, base, paths) {
  const sibling = db.prepare(`
    SELECT 1 FROM generations WHERE folder_name = ? AND trim(base_filename) = ? LIMIT 1
  `).get(folder, base.trim());
  if (sibling) return new Set(paths);

  const rows = db.prepare(`
    WITH candidates AS (SELECT value FROM json_each(?))
    SELECT md_file_path AS file FROM generations WHERE md_file_path IN candidates
    UNION ALL SELECT html_file_path FROM generations WHERE html_file_path IN candidates
    UNION ALL SELECT meta_file_path FROM generations WHERE meta_file_path IN candidates
    UNION ALL SELECT file_path FROM audio_files WHERE file_path IN candidates
  `).all(JSON.stringify(paths));
  return new Set(rows.map(row => row.file));
}

function listDuplicateCandidates(db, cardType) {
  return db.prepare(`
    SELECT id, phrase, card_type, content_hash, folder_name, base_filename,
           generation_date, created_at
    FROM generations
    WHERE card_type = ?
      AND card_type <> 'textbook_track'
    ORDER BY id DESC
  `).all(cardType);
}

function fullTextSearch(db, query, limit = 20) {
  const sql = `
    SELECT g.*,
      snippet(generations_fts, 4, '<mark>', '</mark>', '...', 30) as snippet
    FROM generations_fts
    JOIN generations g ON generations_fts.rowid = g.id
    WHERE generations_fts MATCH @query
      AND g.card_type <> 'textbook_track'
    ORDER BY rank
    LIMIT @limit
  `;
  return db.prepare(sql).all({ query, limit });
}

function getRecent(db, limit = 10) {
  const sql = `
    SELECT g.id, g.phrase, g.llm_provider, g.created_at,
      om.quality_score, om.tokens_total
    FROM generations g
    LEFT JOIN observability_metrics om ON g.id = om.generation_id
    WHERE g.card_type <> 'textbook_track'
    ORDER BY g.created_at DESC
    LIMIT ?
  `;
  return db.prepare(sql).all(limit);
}

function removeWithLearningState(db, id) {
  const transaction = db.transaction(() => {
    const generation = db.prepare('SELECT id FROM generations WHERE id = ?').get(id);
    if (!generation) throw new Error(`Generation with id ${id} not found`);
    const timestamp = new Date().toISOString();
    const sourceItems = db.prepare(`
      SELECT id, content_revision, content_hash FROM study_items
      WHERE generation_id = ? AND lifecycle <> 'archived'
    `).all(id);
    const archived = db.prepare(`
      UPDATE study_items
      SET lifecycle = 'archived', lifecycle_reason = 'source-deleted', updated_at_utc = ?
      WHERE generation_id = ? AND lifecycle <> 'archived'
    `).run(timestamp, id).changes;
    const deletedAnnotations = db.prepare(`
      UPDATE card_annotations
      SET status = 'deleted', version = version + 1, updated_at_utc = ?
      WHERE target_kind = 'generation' AND target_id = ? AND status <> 'deleted'
    `).run(timestamp, id).changes;
    for (const item of sourceItems) {
      enqueueKgSourceSyncJob(db, {
        operation: 'absent',
        sourceKind: 'study_item',
        sourceRefId: Number(item.id),
        sourceRevision: Number(item.content_revision),
        sourceContentHash: item.content_hash,
      }, { now: timestamp });
    }
    // Tag assignments point at targets without a foreign key, so they go with the card.
    const deletedTagAssignments = db.prepare(`
      DELETE FROM manual_tag_assignments WHERE target_kind = 'generation' AND target_id = ?
    `).run(id).changes;
    const deleted = db.prepare('DELETE FROM generations WHERE id = ?').run(id).changes;
    return { deleted, archivedStudyItems: archived, deletedAnnotations, deletedTagAssignments };
  });
  const result = transaction();
  log.info({ id, ...result }, 'deleted generation with learning state preserved');
  return result;
}

function remove(db, id) {
  return removeWithLearningState(db, id).deleted;
}

module.exports = {
  insertGeneration,
  insertError,
  query,
  getTotalCount,
  getById,
  getByFile,
  retainedRecordFiles,
  listDuplicateCandidates,
  fullTextSearch,
  getRecent,
  remove,
  removeWithLearningState,
  // alias `safeJsonParse` re-export for the few external callers that pulled
  // it through dbService — keeps the migration lossless.
  safeJsonParse,
};
