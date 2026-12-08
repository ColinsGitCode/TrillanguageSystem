'use strict';

// SQL for learning sessions, Review Events and schedule states. Rating rules, the scheduler
// and idempotency checks stay in services/learning; the learning service calls these inside
// its own transactions.

function getActiveSession(db) {
  return db.prepare("SELECT * FROM learning_sessions WHERE status = 'active' LIMIT 1").get();
}

function countReviewEventsForDay(db, learningDay, timeZone) {
  return Number(db.prepare(`
    SELECT COUNT(*) AS count FROM learning_review_events
    WHERE learning_day = ? AND time_zone = ?
  `).get(learningDay, timeZone).count);
}

function findReviewEventForItemOnDay(db, studyItemId, learningDay, timeZone) {
  return db.prepare(`
    SELECT id FROM learning_review_events
    WHERE study_item_id = ? AND learning_day = ? AND time_zone = ?
    LIMIT 1
  `).get(studyItemId, learningDay, timeZone);
}

function getSession(db, sessionId) {
  return db.prepare('SELECT * FROM learning_sessions WHERE id = ?').get(sessionId);
}

function insertSession(db, queueId, nowUtc) {
  const result = db.prepare(`
    INSERT INTO learning_sessions(
      queue_id, status, current_entry_id, started_at_utc, last_activity_at_utc
    ) VALUES (?, 'active', NULL, ?, ?)
  `).run(queueId, nowUtc, nowUtc);
  return Number(result.lastInsertRowid);
}

// Points the session at a new current entry (or none) and clears the revealed answer.
function setSessionCurrentEntry(db, sessionId, entryId, nowUtc) {
  db.prepare(`
    UPDATE learning_sessions
    SET current_entry_id = ?, revealed_entry_id = NULL, revealed_at_utc = NULL,
        last_activity_at_utc = ? WHERE id = ?
  `).run(entryId, nowUtc, sessionId);
}

function revealSessionEntry(db, sessionId, entryId, nowUtc) {
  db.prepare(`
    UPDATE learning_sessions
    SET revealed_entry_id = ?, revealed_at_utc = ?, last_activity_at_utc = ?
    WHERE id = ?
  `).run(entryId, nowUtc, nowUtc, sessionId);
}

function closeSession(db, sessionId, status, nowUtc) {
  db.prepare(`
    UPDATE learning_sessions
    SET status = ?, current_entry_id = NULL, revealed_entry_id = NULL,
        revealed_at_utc = NULL, last_activity_at_utc = ?, ended_at_utc = ?
    WHERE id = ?
  `).run(status, nowUtc, nowUtc, sessionId);
}

function countSessionReviewsByRating(db, sessionId) {
  return db.prepare(`
    SELECT rating, COUNT(*) AS count
    FROM learning_review_events
    WHERE session_id = ?
    GROUP BY rating
  `).all(sessionId);
}

function getReviewEvent(db, eventId) {
  return db.prepare('SELECT * FROM learning_review_events WHERE id = ?').get(eventId);
}

function getReviewEventByKey(db, eventKey) {
  return db.prepare('SELECT * FROM learning_review_events WHERE event_key = ?').get(eventKey);
}

function insertReviewEvent(db, event) {
  const result = db.prepare(`
    INSERT INTO learning_review_events(
      event_key, request_hash, study_item_id, session_id, queue_entry_id,
      rating, response_ms, occurred_at_utc, learning_day, time_zone, content_hash,
      before_state_json, after_state_json, algorithm_id, algorithm_version,
      parameters_hash, public_explanation_json, created_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    event.eventKey,
    event.requestHash,
    event.studyItemId,
    event.sessionId,
    event.queueEntryId,
    event.rating,
    event.responseMs,
    event.occurredAtUtc,
    event.learningDay,
    event.timeZone,
    event.contentHash,
    event.beforeStateJson,
    event.afterStateJson,
    event.algorithmId,
    event.algorithmVersion,
    event.parametersHash,
    event.publicExplanationJson,
    event.createdAtUtc
  );
  return Number(result.lastInsertRowid);
}

// The schedule row with the aliases mapSchedule reads.
function getScheduleState(db, studyItemId) {
  return db.prepare(`
    SELECT *, version AS schedule_version, last_event_id AS schedule_last_event_id,
      algorithm_id AS schedule_algorithm_id, algorithm_version AS schedule_algorithm_version,
      parameters_hash AS schedule_parameters_hash, updated_at_utc AS schedule_updated_at_utc
    FROM learning_schedule_states WHERE study_item_id = ?
  `).get(studyItemId);
}

// Optimistic update: returns the number of rows changed, 0 when the version moved on.
function updateScheduleState(db, { studyItemId, expectedVersion, version, state, eventId, algorithm, nowUtc }) {
  return db.prepare(`
    UPDATE learning_schedule_states SET
      fsrs_state = ?, due_at_utc = ?, last_reviewed_at_utc = ?, stability = ?, difficulty = ?,
      elapsed_days = ?, scheduled_days = ?, reps = ?, lapses = ?, step = ?, version = ?,
      last_event_id = ?, algorithm_id = ?, algorithm_version = ?, parameters_hash = ?, updated_at_utc = ?
    WHERE study_item_id = ? AND version = ?
  `).run(
    state.fsrsState, state.dueAtUtc, state.lastReviewedAtUtc, state.stability, state.difficulty,
    state.elapsedDays, state.scheduledDays, state.reps, state.lapses, state.step, version,
    eventId, algorithm.algorithmId, algorithm.algorithmVersion,
    algorithm.parametersHash, nowUtc, studyItemId, expectedVersion
  ).changes;
}

function insertScheduleState(db, { studyItemId, state, eventId, algorithm, nowUtc }) {
  db.prepare(`
    INSERT INTO learning_schedule_states(
      study_item_id, fsrs_state, due_at_utc, last_reviewed_at_utc, stability, difficulty,
      elapsed_days, scheduled_days, reps, lapses, step, version, last_event_id,
      algorithm_id, algorithm_version, parameters_hash, updated_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
  `).run(
    studyItemId, state.fsrsState, state.dueAtUtc, state.lastReviewedAtUtc, state.stability, state.difficulty,
    state.elapsedDays, state.scheduledDays, state.reps, state.lapses, state.step,
    eventId, algorithm.algorithmId, algorithm.algorithmVersion,
    algorithm.parametersHash, nowUtc
  );
}

module.exports = {
  closeSession,
  countReviewEventsForDay,
  countSessionReviewsByRating,
  findReviewEventForItemOnDay,
  getActiveSession,
  getReviewEvent,
  getReviewEventByKey,
  getScheduleState,
  getSession,
  insertReviewEvent,
  insertScheduleState,
  insertSession,
  revealSessionEntry,
  setSessionCurrentEntry,
  updateScheduleState,
};
