'use strict';

// SQL for the learning profile and plan, the admission summary and the plan scope options.
// The rules (revisions, defaults, the scheduler description, scope matching) stay in
// services/learning; the learning service calls these inside its own transactions.

function getProfile(db) {
  return db.prepare('SELECT * FROM learning_profiles WHERE id = 1').get();
}

function getProfileRevision(db) {
  return db.prepare('SELECT revision FROM learning_profiles WHERE id = 1').get();
}

function insertProfile(db, profile) {
  db.prepare(`
    INSERT INTO learning_profiles(
      id, time_zone, scheduler_id, scheduler_version, scheduler_adapter,
      parameters_json, parameters_hash, revision, created_at_utc, updated_at_utc
    ) VALUES (1, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `).run(
    profile.timeZone,
    profile.schedulerId,
    profile.schedulerVersion,
    profile.schedulerAdapter,
    profile.parametersJson,
    profile.parametersHash,
    profile.nowUtc,
    profile.nowUtc
  );
}

function setProfileTimeZone(db, timeZone, nowUtc) {
  db.prepare(`
    UPDATE learning_profiles
    SET time_zone = ?, revision = revision + 1, updated_at_utc = ?
    WHERE id = 1
  `).run(timeZone, nowUtc);
}

function getPlan(db) {
  return db.prepare('SELECT * FROM learning_plans WHERE id = 1').get();
}

function getPlanById(db, planId) {
  return db.prepare('SELECT * FROM learning_plans WHERE id = ?').get(planId);
}

function getPlanRevision(db) {
  return db.prepare('SELECT revision FROM learning_plans WHERE id = 1').get();
}

function getPlanScope(db) {
  return db.prepare('SELECT scope_json FROM learning_plans WHERE id = 1').get();
}

function insertPlan(db, { scopeJson, dailyActionGoal, dailyNewLimit, nowUtc }) {
  db.prepare(`
    INSERT INTO learning_plans(
      id, status, scope_json, daily_action_goal, daily_new_limit,
      revision, created_at_utc, updated_at_utc
    ) VALUES (1, 'active', ?, ?, ?, 1, ?, ?)
  `).run(scopeJson, dailyActionGoal, dailyNewLimit, nowUtc, nowUtc);
}

function updatePlan(db, { scopeJson, dailyActionGoal, dailyNewLimit, nowUtc }) {
  db.prepare(`
    UPDATE learning_plans
    SET status = 'active', scope_json = ?, daily_action_goal = ?, daily_new_limit = ?,
        revision = revision + 1, updated_at_utc = ?
    WHERE id = 1
  `).run(scopeJson, dailyActionGoal, dailyNewLimit, nowUtc);
}

function setPlanStatus(db, status, nowUtc) {
  db.prepare(`
    UPDATE learning_plans SET status = ?, revision = revision + 1, updated_at_utc = ? WHERE id = 1
  `).run(status, nowUtc);
}

function countAdmissionsByStatus(db) {
  return db.prepare(`
    SELECT status, COUNT(*) AS count
    FROM learning_source_admissions
    GROUP BY status
  `).all();
}

// Scope options: callers pass a non-empty list of generation ids.
function countActiveTagsByValue(db, generationIds) {
  return db.prepare(`
    SELECT namespace, normalized_value AS value, COUNT(DISTINCT generation_id) AS generation_count
    FROM card_tags
    WHERE status = 'active' AND generation_id IN (${generationIds.map(() => '?').join(',')})
    GROUP BY namespace, normalized_value
    ORDER BY namespace, generation_count DESC, normalized_value
  `).all(...generationIds);
}

function generationDateRange(db, generationIds) {
  return db.prepare(`
    SELECT MIN(generation_date) AS min_date, MAX(generation_date) AS max_date
    FROM generations
    WHERE id IN (${generationIds.map(() => '?').join(',')})
  `).get(...generationIds);
}

function listPublishedTextbookTrackOptions(db) {
  return db.prepare(`
    SELECT t.id, t.track_number, t.title, t.status, c.course_key, c.title AS course_title,
      COUNT(si.id) AS study_item_count
    FROM textbook_tracks t
    JOIN textbook_courses c ON c.id = t.course_id
    JOIN study_items si ON si.generation_id = t.generation_id
    WHERE t.status = 'published'
      AND si.lifecycle = 'active'
      AND si.unit_kind IN ('textbook_en', 'textbook_ja')
    GROUP BY t.id
    ORDER BY c.course_key, t.display_order, t.track_number
  `).all();
}

module.exports = {
  countActiveTagsByValue,
  countAdmissionsByStatus,
  generationDateRange,
  getPlan,
  getPlanById,
  getPlanRevision,
  getPlanScope,
  getProfile,
  getProfileRevision,
  insertPlan,
  insertProfile,
  listPublishedTextbookTrackOptions,
  setPlanStatus,
  setProfileTimeZone,
  updatePlan,
};
