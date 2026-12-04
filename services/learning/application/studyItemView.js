'use strict';

const { learningError } = require('../domain/learningErrors');
const {
  extractStudyUnitMarkdown,
  labeledValue,
  scenarioAudioMatches,
} = require('../domain/studyItemContent');
const { integer, mapSchedule, parseJson } = require('./learningSupport');

// The Study Item view model (GET /api/learning/items/:id): the item, its card
// content, schedule, review history, annotations and pronunciation overlay.

function annotationReference(target, annotations, count = null) {
  const activeHighlights = count ?? annotations.filter(
    (annotation) => annotation.status === 'active' && annotation.annotationKind === 'highlight'
  ).length;
  return activeHighlights > 0 ? {
    targetKind: target.targetKind,
    targetId: Number(target.targetId),
    targetRevision: target.targetRevision,
    count: activeHighlights,
    source: 'card_annotations',
  } : null;
}

async function getStudyItemView(service, itemId) {
  const id = integer(itemId, 'itemId', { min: 1 });
  const row = service.db.prepare(`
    SELECT si.*, g.phrase, g.card_type, g.folder_name, g.base_filename,
      g.markdown_content, g.en_translation, g.ja_translation, g.zh_translation,
      g.generation_date
    FROM study_items si
    LEFT JOIN generations g ON g.id = si.generation_id
    WHERE si.id = ?
  `).get(id);
  if (!row) throw learningError('LEARNING_ITEM_NOT_FOUND', 'Study Item not found', 404);
  if (row.lifecycle === 'archived') throw learningError('LEARNING_ITEM_ARCHIVED', 'The Study Item is archived', 410);
  if (row.lifecycle !== 'active' || !row.generation_id) {
    throw learningError('LEARNING_SOURCE_INELIGIBLE', 'The Study Item is not eligible for learning', 409);
  }
  const locator = parseJson(row.unit_locator_json, {});
  if (row.unit_kind === 'textbook_en' || row.unit_kind === 'textbook_ja') {
    const expression = service.db.prepare(`
      SELECT er.*, e.expression_key, rev.projection_hash, tr.id AS track_id, tr.track_number, tr.title AS track_title,
        c.course_key, c.title AS course_title
      FROM textbook_expression_revisions er
      JOIN textbook_expressions e ON e.id = er.expression_id
      JOIN textbook_track_revisions rev ON rev.id = er.revision_id
      JOIN textbook_tracks tr ON tr.id = rev.track_id
      JOIN textbook_courses c ON c.id = tr.course_id
      WHERE er.id = ?
      LIMIT 1
    `).get(Number(locator.expressionRevisionId || 0));
    if (!expression) {
      throw learningError('LEARNING_SOURCE_INELIGIBLE', 'The textbook expression backing this Study Item is missing', 409);
    }
    const direction = row.unit_kind === 'textbook_en' ? 'en' : 'ja';
    const targetLanguages = [direction];
    const targetText = direction === 'en' ? expression.official_en_text : expression.official_ja_text;
    let highlightFragments = null;
    let currentAnnotationReference = null;
    if (service.annotationsEnabled) {
      if (!service.textbookAnnotationService) {
        throw learningError(
          'LEARNING_ANNOTATION_READER_UNAVAILABLE',
          'The textbook annotation reader is unavailable',
          503
        );
      }
      const projection = await service.textbookAnnotationService.expressionProjection(
        expression.track_id,
        expression.id
      );
      highlightFragments = projection.fragments;
      currentAnnotationReference = annotationReference(
        projection.target,
        [],
        projection.fragments.annotationCount
      );
    }
    const markdown = [
      `### ${expression.course_title} · Track ${String(expression.track_number).padStart(2, '0')} · ${expression.expression_key}`,
      '',
      `- **中文提示**: ${highlightFragments?.zh || expression.zh_cue_text}`,
      `- **English**: ${highlightFragments?.en || expression.official_en_text}`,
      `- **日本語**: ${highlightFragments?.ja || expression.ja_ruby_html || expression.official_ja_text}`,
    ].join('\n');
    const pronunciationProjection = service.pronunciationService
      ? await service.pronunciationService.readTextbookExpression(expression.expression_id)
      : null;
    const localizedPronunciation = pronunciationProjection
      ? service.pronunciationService.localizeProjection(
        markdown,
        pronunciationProjection.plainText,
        pronunciationProjection.tokens,
        expression.official_ja_text
      )
      : null;
    const scheduleRow = service.db.prepare(`
      SELECT *, version AS schedule_version, last_event_id AS schedule_last_event_id,
        algorithm_id AS schedule_algorithm_id, algorithm_version AS schedule_algorithm_version,
        parameters_hash AS schedule_parameters_hash, updated_at_utc AS schedule_updated_at_utc
      FROM learning_schedule_states WHERE study_item_id = ?
    `).get(row.id);
    const scheduleState = mapSchedule(scheduleRow ? { ...scheduleRow, study_item_id: row.id } : null);
    const audioSuffix = `_${direction}_expr_${String(expression.expression_key || '').replace(/^expr:/u, '').replace(/[^a-z0-9]+/giu, '_')}`;
    const audioFiles = service.db.prepare(`
      SELECT id, language, text, filename_suffix, tts_provider, tts_model, tts_voice, status
      FROM audio_files
      WHERE generation_id = ? AND filename_suffix = ?
      ORDER BY id DESC
    `).all(row.generation_id, audioSuffix).map((audio) => ({
      ...audio,
      playback_url: `/api/textbooks/audio/${audio.id}/content`,
    }));
    return {
      id: Number(row.id),
      unitKind: row.unit_kind,
      unitKey: row.unit_key,
      locator,
      lifecycle: row.lifecycle,
      contentRevision: Number(row.content_revision),
      source: {
        generationId: Number(row.generation_id),
        cardType: row.card_type,
        title: `${expression.track_title} · ${expression.expression_key}`,
        folder: row.folder_name,
        baseFilename: row.base_filename,
        generationDate: row.generation_date,
        contentHash: row.content_hash,
      },
      prompt: { language: 'zh', text: expression.zh_cue_text, targetLanguages },
      answer: { targetText, markdown },
      scheduleState,
      expectedScheduleVersion: scheduleState?.version || 0,
      audioFiles,
      annotationReference: currentAnnotationReference,
      pronunciation: localizedPronunciation ? {
        targetKind: 'textbook_expression',
        targetId: Number(expression.expression_id),
        sourceContentHash: pronunciationProjection.document.sourceContentHash,
        persisted: pronunciationProjection.document.persisted !== false,
        documentRevision: Number(pronunciationProjection.document.revision || 0),
        plainText: localizedPronunciation.plainText,
        tokens: localizedPronunciation.tokens,
      } : null,
    };
  }
  const targetLanguages = row.unit_kind === 'scenario_bilingual' ? ['en', 'ja']
    : row.unit_kind === 'trilingual_en' ? ['en']
      : row.unit_kind === 'whole_card' ? ['en', 'ja'] : ['ja'];
  const unitMarkdown = extractStudyUnitMarkdown(row.markdown_content, row.unit_kind, locator);
  const promptText = row.unit_kind === 'scenario_bilingual'
    ? (labeledValue(unitMarkdown, '中文') || row.phrase)
    : row.unit_kind === 'grammar_ja' ? row.phrase : (row.zh_translation || row.phrase);
  const targetText = row.unit_kind === 'scenario_bilingual' ? {
    en: labeledValue(unitMarkdown, '英文'),
    ja: labeledValue(unitMarkdown, '日本語'),
  } : row.unit_kind === 'trilingual_en' ? row.en_translation
    : row.unit_kind === 'trilingual_ja' || row.unit_kind === 'grammar_ja' ? row.ja_translation : null;
  const audioFiles = service.db.prepare(`
    SELECT id, language, text, filename_suffix, file_path, tts_provider, tts_model, tts_voice, status
    FROM audio_files WHERE generation_id = ? ORDER BY language, filename_suffix
  `).all(row.generation_id).filter((audio) => targetLanguages.includes(audio.language))
    .filter((audio) => row.unit_kind !== 'scenario_bilingual' || scenarioAudioMatches(audio, locator));
  let currentAnnotationReference = null;
  if (service.annotationsEnabled) {
    if (!service.annotationService) {
      throw learningError(
        'LEARNING_ANNOTATION_READER_UNAVAILABLE',
        'The card annotation reader is unavailable',
        503
      );
    }
    const annotationResult = service.annotationService.list('generation', row.generation_id);
    currentAnnotationReference = annotationReference(
      annotationResult.target,
      annotationResult.annotations
    );
  }
  const scheduleRow = service.db.prepare(`
    SELECT *, version AS schedule_version, last_event_id AS schedule_last_event_id,
      algorithm_id AS schedule_algorithm_id, algorithm_version AS schedule_algorithm_version,
      parameters_hash AS schedule_parameters_hash, updated_at_utc AS schedule_updated_at_utc
    FROM learning_schedule_states WHERE study_item_id = ?
  `).get(row.id);
  const scheduleState = mapSchedule(scheduleRow ? { ...scheduleRow, study_item_id: row.id } : null);
  const pronunciationProjection = service.pronunciationService && targetLanguages.includes('ja')
    ? await service.pronunciationService.readGeneration(row.generation_id)
    : null;
  const localizedPronunciation = pronunciationProjection
    ? service.pronunciationService.localizeProjection(
      unitMarkdown,
      pronunciationProjection.plainText,
      pronunciationProjection.tokens,
      typeof targetText === 'string' ? targetText : targetText?.ja || ''
    )
    : null;
  return {
    id: Number(row.id),
    unitKind: row.unit_kind,
    unitKey: row.unit_key,
    locator,
    lifecycle: row.lifecycle,
    contentRevision: Number(row.content_revision),
    source: {
      generationId: Number(row.generation_id),
      cardType: row.card_type,
      title: row.phrase,
      folder: row.folder_name,
      baseFilename: row.base_filename,
      generationDate: row.generation_date,
      contentHash: row.content_hash,
    },
    prompt: { language: 'zh', text: promptText, targetLanguages },
    answer: { targetText, markdown: unitMarkdown },
    scheduleState,
    expectedScheduleVersion: scheduleState?.version || 0,
    audioFiles,
    annotationReference: currentAnnotationReference,
    pronunciation: localizedPronunciation ? {
      targetKind: 'generation',
      targetId: Number(row.generation_id),
      sourceContentHash: pronunciationProjection.document.sourceContentHash,
      persisted: pronunciationProjection.document.persisted !== false,
      documentRevision: Number(pronunciationProjection.document.revision || 0),
      plainText: localizedPronunciation.plainText,
      tokens: localizedPronunciation.tokens,
    } : null,
  };
}

module.exports = {
  getStudyItemView,
};
