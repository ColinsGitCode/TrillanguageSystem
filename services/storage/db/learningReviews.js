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

module.exports = {
  countReviewEventsForDay,
  findReviewEventForItemOnDay,
  getActiveSession,
};
