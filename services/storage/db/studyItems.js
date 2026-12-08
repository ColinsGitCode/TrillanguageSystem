'use strict';

// SQL for reading Study Items and what the Study Item view shows with them: the source
// card, the textbook expression revision a textbook item points at, and the audio files.
// Lifecycle rules and the view model stay in services/learning.

function getStudyItem(db, studyItemId) {
  return db.prepare('SELECT * FROM study_items WHERE id = ?').get(studyItemId);
}

function getStudyItemWithSource(db, studyItemId) {
  return db.prepare(`
    SELECT si.*, g.phrase, g.card_type, g.folder_name, g.base_filename,
      g.markdown_content, g.en_translation, g.ja_translation, g.zh_translation,
      g.generation_date
    FROM study_items si
    LEFT JOIN generations g ON g.id = si.generation_id
    WHERE si.id = ?
  `).get(studyItemId);
}

function getTextbookExpressionRevision(db, expressionRevisionId) {
  return db.prepare(`
    SELECT er.*, e.expression_key, rev.projection_hash, tr.id AS track_id, tr.track_number, tr.title AS track_title,
      c.course_key, c.title AS course_title
    FROM textbook_expression_revisions er
    JOIN textbook_expressions e ON e.id = er.expression_id
    JOIN textbook_track_revisions rev ON rev.id = er.revision_id
    JOIN textbook_tracks tr ON tr.id = rev.track_id
    JOIN textbook_courses c ON c.id = tr.course_id
    WHERE er.id = ?
    LIMIT 1
  `).get(expressionRevisionId);
}

function listTextbookExpressionAudio(db, generationId, filenameSuffix) {
  return db.prepare(`
    SELECT id, language, text, filename_suffix, tts_provider, tts_model, tts_voice, status
    FROM audio_files
    WHERE generation_id = ? AND filename_suffix = ?
    ORDER BY id DESC
  `).all(generationId, filenameSuffix);
}

function listCardAudio(db, generationId) {
  return db.prepare(`
    SELECT id, language, text, filename_suffix, file_path, tts_provider, tts_model, tts_voice, status
    FROM audio_files WHERE generation_id = ? ORDER BY language, filename_suffix
  `).all(generationId);
}

module.exports = {
  getStudyItem,
  getStudyItemWithSource,
  getTextbookExpressionRevision,
  listCardAudio,
  listTextbookExpressionAudio,
};
