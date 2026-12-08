'use strict';

// Read-only SQL for learning history and outcome metrics: Review Events, queue assignments,
// sessions, manual intents and card engagement events within a range of learning days,
// optionally narrowed to one Study Item kind. The metrics themselves are computed in
// services/learning. Nothing here writes.

function availableDayRange(db) {
  return db.prepare(`
    SELECT MIN(day) AS start_day, MAX(day) AS end_day
    FROM (
      SELECT learning_day AS day FROM learning_review_events
      UNION ALL
      SELECT learning_day AS day FROM learning_daily_queues
      UNION ALL
      SELECT learning_day AS day FROM learning_manual_queue_intents
      UNION ALL
      SELECT learning_day AS day FROM card_engagement_events
    )
  `).get();
}

function listReviewEvents(db, startDay, endDay, unitKind) {
  const unitClause = unitKind ? ' AND item.unit_kind = ?' : '';
  return db.prepare(`
    SELECT event.id, event.event_key, event.study_item_id, event.session_id,
           event.queue_entry_id, event.rating, event.response_ms,
           event.occurred_at_utc, event.learning_day,
           item.unit_kind, item.unit_key, item.lifecycle, item.generation_id,
           generation.card_type, generation.phrase AS source_title
    FROM learning_review_events event
    JOIN study_items item ON item.id = event.study_item_id
    LEFT JOIN generations generation ON generation.id = item.generation_id
    WHERE event.learning_day BETWEEN ? AND ?${unitClause}
    ORDER BY event.occurred_at_utc DESC, event.id DESC
  `).all(startDay, endDay, ...(unitKind ? [unitKind] : []));
}

function listQueueAssignments(db, startDay, endDay, unitKind) {
  const unitClause = unitKind ? ' AND item.unit_kind = ?' : '';
  return db.prepare(`
    SELECT queue.id, queue.learning_day, queue.snapshot_json,
           entry.id AS entry_id, entry.study_item_id, entry.bucket,
           item.unit_kind,
           CASE WHEN event.id IS NULL THEN 0 ELSE 1 END AS reviewed
    FROM learning_daily_queues queue
    LEFT JOIN learning_queue_entries entry ON entry.queue_id = queue.id
    LEFT JOIN study_items item ON item.id = entry.study_item_id
    LEFT JOIN learning_review_events event ON event.queue_entry_id = entry.id
    WHERE queue.learning_day BETWEEN ? AND ?${unitClause}
    ORDER BY queue.learning_day, queue.id, entry.id
  `).all(startDay, endDay, ...(unitKind ? [unitKind] : []));
}

function listSessions(db, startDay, endDay, unitKind) {
  return db.prepare(`
    SELECT session.id, session.status, queue.learning_day,
           COUNT(event.id) AS review_count
    FROM learning_sessions session
    JOIN learning_daily_queues queue ON queue.id = session.queue_id
    LEFT JOIN learning_review_events event ON event.session_id = session.id
    ${unitKind ? 'LEFT JOIN study_items item ON item.id = event.study_item_id' : ''}
    WHERE queue.learning_day BETWEEN ? AND ?${unitKind ? ' AND (item.unit_kind = ? OR event.id IS NULL)' : ''}
    GROUP BY session.id
    ORDER BY session.id
  `).all(startDay, endDay, ...(unitKind ? [unitKind] : []));
}

function listManualIntents(db, startDay, endDay, unitKind) {
  return db.prepare(`
    SELECT intent.learning_day, intent.status, intent.study_item_id, item.unit_kind
    FROM learning_manual_queue_intents intent
    JOIN study_items item ON item.id = intent.study_item_id
    WHERE intent.learning_day BETWEEN ? AND ?
      AND intent.status <> 'cancelled'${unitKind ? ' AND item.unit_kind = ?' : ''}
    ORDER BY intent.learning_day, intent.id
  `).all(startDay, endDay, ...(unitKind ? [unitKind] : []));
}

function listEngagementEvents(db, startDay, endDay) {
  return db.prepare(`
    SELECT event.id, event.event_kind, event.learning_day, event.created_at_utc,
           event.generation_id, event.phrase_normalized, event.card_type,
           generation.folder_name, generation.base_filename
    FROM card_engagement_events event
    LEFT JOIN generations generation ON generation.id = event.generation_id
    WHERE event.learning_day BETWEEN ? AND ?
    ORDER BY event.id DESC
  `).all(startDay, endDay);
}

module.exports = {
  availableDayRange,
  listEngagementEvents,
  listManualIntents,
  listQueueAssignments,
  listReviewEvents,
  listSessions,
};
