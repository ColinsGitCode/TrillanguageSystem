'use strict';

// SQL for the daily learning queues, their entries and the manual queue intents. Queue
// selection, ordering policy and the intent rules stay in services/learning; the learning
// service calls these inside its own transactions.

function supersedeReadyQueues(db, nowUtc) {
  db.prepare(`
    UPDATE learning_daily_queues
    SET status = 'superseded', updated_at_utc = ?
    WHERE status = 'ready'
  `).run(nowUtc);
}

function supersedeReadyQueuesForDay(db, learningDay, nowUtc) {
  db.prepare(`
    UPDATE learning_daily_queues SET status = 'superseded', updated_at_utc = ?
    WHERE plan_id = 1 AND learning_day = ? AND status = 'ready'
  `).run(nowUtc, learningDay);
}

function getQueue(db, queueId) {
  return db.prepare('SELECT * FROM learning_daily_queues WHERE id = ?').get(queueId);
}

function findQueueForRevision(db, learningDay, planRevision, profileRevision) {
  return db.prepare(`
    SELECT * FROM learning_daily_queues
    WHERE plan_id = 1 AND learning_day = ? AND plan_revision = ? AND profile_revision = ?
  `).get(learningDay, planRevision, profileRevision);
}

function findLatestQueueForRevision(db, learningDay, planRevision, profileRevision) {
  return db.prepare(`
    SELECT * FROM learning_daily_queues
    WHERE plan_id = 1 AND learning_day = ? AND plan_revision = ? AND profile_revision = ?
    ORDER BY id DESC LIMIT 1
  `).get(learningDay, planRevision, profileRevision);
}

function getQueueWithGoal(db, queueId) {
  return db.prepare(`
    SELECT q.*, p.daily_action_goal FROM learning_daily_queues q
    JOIN learning_plans p ON p.id = q.plan_id WHERE q.id = ?
  `).get(queueId);
}

function insertQueue(db, { learningDay, timeZone, planRevision, profileRevision, snapshotJson, nowUtc }) {
  const result = db.prepare(`
    INSERT INTO learning_daily_queues(
      plan_id, learning_day, time_zone, plan_revision, profile_revision,
      status, snapshot_json, created_at_utc, updated_at_utc
    ) VALUES (1, ?, ?, ?, ?, 'ready', ?, ?, ?)
  `).run(learningDay, timeZone, planRevision, profileRevision, snapshotJson, nowUtc, nowUtc);
  return Number(result.lastInsertRowid);
}

function setQueueStatus(db, queueId, status, nowUtc) {
  db.prepare(`
    UPDATE learning_daily_queues SET status = ?, updated_at_utc = ? WHERE id = ?
  `).run(status, nowUtc, queueId);
}

function countEntriesByStatus(db, queueId) {
  return db.prepare(`
    SELECT status, COUNT(*) AS count FROM learning_queue_entries
    WHERE queue_id = ? GROUP BY status
  `).all(queueId);
}

// Each entry carries its explanation already serialized as explanationJson.
function insertQueueEntries(db, queueId, entries, nowUtc) {
  const insert = db.prepare(`
    INSERT INTO learning_queue_entries(
      queue_id, study_item_id, reason, bucket, provider_score, explanation_json,
      available_at_utc, due_at_utc, status, attempts, created_at_utc, updated_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)
  `);
  for (const entry of entries) {
    insert.run(
      queueId,
      entry.studyItemId,
      entry.reason,
      entry.bucket,
      entry.providerScore,
      entry.explanationJson,
      entry.availableAtUtc,
      entry.dueAtUtc,
      nowUtc,
      nowUtc
    );
  }
}

function insertManualEntry(db, { queueId, studyItemId, reason, bucket, explanationJson, availableAtUtc, dueAtUtc, nowUtc }) {
  const result = db.prepare(`
    INSERT INTO learning_queue_entries(
      queue_id, study_item_id, reason, bucket, provider_score, explanation_json,
      available_at_utc, due_at_utc, status, attempts, created_at_utc, updated_at_utc
    ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 'pending', 0, ?, ?)
  `).run(queueId, studyItemId, reason, bucket, explanationJson, availableAtUtc, dueAtUtc, nowUtc, nowUtc);
  return Number(result.lastInsertRowid);
}

// The queue's entries with a short summary of each Study Item, in queue order.
function listQueueEntries(db, queueId) {
  return db.prepare(`
    SELECT entry.id, entry.study_item_id, entry.reason, entry.bucket,
           entry.provider_score, entry.explanation_json, entry.available_at_utc,
           entry.due_at_utc, entry.status, entry.attempts, entry.last_event_id,
           item.unit_kind, item.unit_key, generation.phrase AS source_title,
           generation.card_type
    FROM learning_queue_entries entry
    JOIN study_items item ON item.id = entry.study_item_id
    LEFT JOIN generations generation ON generation.id = item.generation_id
    WHERE entry.queue_id = ?
    ORDER BY entry.bucket, COALESCE(entry.available_at_utc, ''),
             COALESCE(entry.due_at_utc, ''), COALESCE(entry.provider_score, 0) DESC,
             entry.study_item_id
  `).all(queueId);
}

function getEntry(db, entryId) {
  return db.prepare('SELECT * FROM learning_queue_entries WHERE id = ?').get(entryId);
}

function findEntryForItem(db, queueId, studyItemId) {
  return db.prepare(`
    SELECT * FROM learning_queue_entries WHERE queue_id = ? AND study_item_id = ?
  `).get(queueId, studyItemId);
}

function countManualIntentsForDay(db, planId, learningDay) {
  return Number(db.prepare(`
    SELECT COUNT(*) AS count
    FROM learning_manual_queue_intents
    WHERE plan_id = ? AND learning_day = ? AND status <> 'cancelled'
  `).get(planId, learningDay).count);
}

function expireManualIntentsBefore(db, learningDay, nowUtc) {
  db.prepare(`
    UPDATE learning_manual_queue_intents
    SET status = 'expired', expired_at_utc = ?, updated_at_utc = ?
    WHERE status = 'active' AND learning_day < ?
  `).run(nowUtc, nowUtc, learningDay);
}

// The day's intents with their queue entry and a short summary of each Study Item.
function listManualIntentsForDay(db, planId, learningDay) {
  return db.prepare(`
    SELECT intent.*, item.unit_kind, item.unit_key, generation.phrase AS source_title,
           generation.card_type, entry.reason, entry.bucket, entry.provider_score,
           entry.explanation_json, entry.available_at_utc, entry.due_at_utc,
           entry.status AS entry_status, entry.attempts, entry.last_event_id
    FROM learning_manual_queue_intents intent
    JOIN learning_queue_entries entry ON entry.id = intent.queue_entry_id
    JOIN study_items item ON item.id = intent.study_item_id
    LEFT JOIN generations generation ON generation.id = item.generation_id
    WHERE intent.plan_id = ? AND intent.learning_day = ?
    ORDER BY intent.created_at_utc, intent.id
  `).all(planId, learningDay);
}

function getManualIntent(db, intentId) {
  return db.prepare('SELECT * FROM learning_manual_queue_intents WHERE id = ?').get(intentId);
}

function getManualIntentByKey(db, intentKey) {
  return db.prepare(
    'SELECT * FROM learning_manual_queue_intents WHERE intent_key = ?'
  ).get(intentKey);
}

function findManualIntentForItem(db, planId, learningDay, studyItemId) {
  return db.prepare(`
    SELECT * FROM learning_manual_queue_intents
    WHERE plan_id = ? AND learning_day = ? AND study_item_id = ?
  `).get(planId, learningDay, studyItemId);
}

function insertManualIntent(db, intent) {
  const result = db.prepare(`
    INSERT INTO learning_manual_queue_intents(
      intent_key, request_hash, plan_id, learning_day, time_zone,
      queue_id, queue_entry_id, study_item_id, policy_version, status,
      created_at_utc, updated_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
  `).run(
    intent.intentKey,
    intent.requestHash,
    intent.planId,
    intent.learningDay,
    intent.timeZone,
    intent.queueId,
    intent.queueEntryId,
    intent.studyItemId,
    intent.policyVersion,
    intent.nowUtc,
    intent.nowUtc
  );
  return Number(result.lastInsertRowid);
}

// The next entry a session may show: waiting, already available, in queue order.
function nextAvailableEntry(db, queueId, nowUtc) {
  return db.prepare(`
    SELECT * FROM learning_queue_entries
    WHERE queue_id = ? AND status IN ('pending', 'deferred')
      AND (available_at_utc IS NULL OR available_at_utc <= ?)
    ORDER BY bucket, COALESCE(available_at_utc, ''), COALESCE(due_at_utc, ''),
             COALESCE(provider_score, 0) DESC, study_item_id
    LIMIT 1
  `).get(queueId, nowUtc);
}

function nextAvailableAt(db, queueId) {
  return db.prepare(`
    SELECT MIN(available_at_utc) AS value FROM learning_queue_entries
    WHERE queue_id = ? AND status IN ('pending', 'deferred')
  `).get(queueId).value;
}

function setEntryStatus(db, entryId, status, nowUtc) {
  db.prepare('UPDATE learning_queue_entries SET status = ?, updated_at_utc = ? WHERE id = ?')
    .run(status, nowUtc, entryId);
}

// Entries a session left active or skipped wait again when the session starts or ends.
function returnSessionEntriesToPending(db, queueId, nowUtc) {
  db.prepare(`
    UPDATE learning_queue_entries SET status = 'pending', updated_at_utc = ?
    WHERE queue_id = ? AND status IN ('skipped', 'active')
  `).run(nowUtc, queueId);
}

function countUnfinishedEntries(db, queueId) {
  return Number(db.prepare(`
    SELECT COUNT(*) AS count FROM learning_queue_entries
    WHERE queue_id = ? AND status IN ('pending', 'deferred', 'skipped', 'active')
  `).get(queueId).count);
}

function countWaitingEntries(db, queueId) {
  return Number(db.prepare(`
    SELECT COUNT(*) AS count FROM learning_queue_entries
    WHERE queue_id = ? AND status IN ('pending', 'deferred')
  `).get(queueId).count);
}

function recordEntryReview(db, entryId, review) {
  db.prepare(`
    UPDATE learning_queue_entries SET
      reason = ?, bucket = ?, provider_score = ?, explanation_json = ?,
      available_at_utc = ?, due_at_utc = ?, status = ?,
      attempts = attempts + 1, last_event_id = ?, updated_at_utc = ?
    WHERE id = ?
  `).run(
    review.reason,
    review.bucket,
    review.providerScore,
    review.explanationJson,
    review.availableAtUtc,
    review.dueAtUtc,
    review.status,
    review.eventId,
    review.nowUtc,
    entryId
  );
}

function completeManualIntentsForEntry(db, { entryId, studyItemId, eventId, nowUtc }) {
  db.prepare(`
    UPDATE learning_manual_queue_intents
    SET status = 'completed', completion_review_event_id = ?, completed_at_utc = ?, updated_at_utc = ?
    WHERE queue_entry_id = ? AND study_item_id = ? AND status = 'active'
  `).run(eventId, nowUtc, nowUtc, entryId, studyItemId);
}

module.exports = {
  completeManualIntentsForEntry,
  countEntriesByStatus,
  countManualIntentsForDay,
  countUnfinishedEntries,
  countWaitingEntries,
  expireManualIntentsBefore,
  findEntryForItem,
  findLatestQueueForRevision,
  findManualIntentForItem,
  findQueueForRevision,
  getEntry,
  getManualIntent,
  getManualIntentByKey,
  getQueue,
  getQueueWithGoal,
  insertManualEntry,
  insertManualIntent,
  insertQueue,
  insertQueueEntries,
  listManualIntentsForDay,
  listQueueEntries,
  nextAvailableAt,
  nextAvailableEntry,
  recordEntryReview,
  returnSessionEntriesToPending,
  setEntryStatus,
  setQueueStatus,
  supersedeReadyQueues,
  supersedeReadyQueuesForDay,
};
