'use strict';

// SQL for the Study Items a learning plan can draw from: every active item of an admitted
// source with its schedule and last rating, and the active card tags of their cards.
// Scope matching and queue selection stay in services/learning.

function listCandidateRows(db) {
  return db.prepare(`
    SELECT
      si.id AS study_item_id, si.generation_id, si.source_generation_id,
      si.unit_kind, si.unit_locator_json, si.lifecycle, g.card_type, g.generation_date,
      g.folder_name, g.phrase AS source_title,
      ss.fsrs_state, ss.due_at_utc, ss.last_reviewed_at_utc,
      ss.stability, ss.difficulty, ss.elapsed_days, ss.scheduled_days,
      ss.reps, ss.lapses, ss.step, ss.version AS schedule_version,
      ss.last_event_id AS schedule_last_event_id,
      ss.algorithm_id AS schedule_algorithm_id,
      ss.algorithm_version AS schedule_algorithm_version,
      ss.parameters_hash AS schedule_parameters_hash,
      ss.updated_at_utc AS schedule_updated_at_utc,
      (
        SELECT rating FROM learning_review_events event
        WHERE event.study_item_id = si.id
        ORDER BY event.id DESC LIMIT 1
      ) AS last_rating
    FROM study_items si
    JOIN generations g ON g.id = si.generation_id
    JOIN learning_source_admissions admission ON admission.generation_id = si.generation_id
    LEFT JOIN learning_schedule_states ss ON ss.study_item_id = si.id
    WHERE si.lifecycle = 'active'
      AND admission.status IN ('eligible', 'whole-card-only')
      AND admission.materialization_disposition IN ('create-items', 'adopt-existing')
    ORDER BY si.id
  `).all();
}

// Callers pass a non-empty list of generation ids.
function listActiveTagsForGenerations(db, generationIds) {
  return db.prepare(`
    SELECT generation_id, namespace, value, normalized_value, source,
           rule_version, rule_key, evidence_json
    FROM card_tags
    WHERE status = 'active' AND generation_id IN (${generationIds.map(() => '?').join(',')})
    ORDER BY generation_id, namespace, normalized_value
  `).all(...generationIds);
}

// The active Study Items of one card and whether each already has a schedule.
function listGenerationStudyItems(db, generationId) {
  return db.prepare(`
    SELECT item.id,
           CASE WHEN schedule.study_item_id IS NULL THEN 0 ELSE 1 END AS already_scheduled
    FROM study_items item
    LEFT JOIN learning_schedule_states schedule ON schedule.study_item_id = item.id
    WHERE item.generation_id = ? AND item.lifecycle = 'active'
    ORDER BY item.id
  `).all(generationId);
}

module.exports = {
  listActiveTagsForGenerations,
  listCandidateRows,
  listGenerationStudyItems,
};
