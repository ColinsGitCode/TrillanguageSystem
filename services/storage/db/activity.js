'use strict';

// Read-only projection queries for the Activity Center.

function activeLearningSessionProgress(db) {
  return db.prepare(`
    SELECT session.id, session.queue_id, session.last_activity_at_utc,
      queue.learning_day,
      COUNT(entry.id) AS total,
      SUM(CASE WHEN entry.status IN ('completed', 'skipped') THEN 1 ELSE 0 END) AS completed
    FROM learning_sessions session
    JOIN learning_daily_queues queue ON queue.id = session.queue_id
    LEFT JOIN learning_queue_entries entry ON entry.queue_id = session.queue_id
    WHERE session.status = 'active'
    GROUP BY session.id
    LIMIT 1
  `).get() || null;
}

module.exports = { activeLearningSessionProgress };
