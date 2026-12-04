'use strict';

const crypto = require('node:crypto');
const { learningError } = require('../domain/learningErrors');

// Small value helpers shared by the learning application modules.

function parseJson(value, fallback = null) {
  try {
    return JSON.parse(value);
  } catch (_error) {
    return fallback;
  }
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function integer(value, field, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw learningError('LEARNING_INVALID_REQUEST', `${field} must be an integer from ${min} to ${max}`, 400);
  }
  return parsed;
}

function isoInstant(value, field = 'instant') {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw learningError('LEARNING_INVALID_REQUEST', `${field} must be a valid UTC instant`, 400);
  }
  return parsed.toISOString();
}

function mapSchedule(row) {
  if (!row || row.schedule_version === null || row.schedule_version === undefined) return null;
  return {
    studyItemId: Number(row.study_item_id),
    fsrsState: row.fsrs_state,
    dueAtUtc: row.due_at_utc,
    lastReviewedAtUtc: row.last_reviewed_at_utc,
    stability: row.stability,
    difficulty: row.difficulty,
    elapsedDays: Number(row.elapsed_days || 0),
    scheduledDays: Number(row.scheduled_days || 0),
    reps: Number(row.reps || 0),
    lapses: Number(row.lapses || 0),
    step: Number(row.step || 0),
    version: Number(row.schedule_version || 0),
    lastEventId: row.schedule_last_event_id ? Number(row.schedule_last_event_id) : null,
    algorithmId: row.schedule_algorithm_id,
    algorithmVersion: row.schedule_algorithm_version,
    parametersHash: row.schedule_parameters_hash,
    updatedAtUtc: row.schedule_updated_at_utc,
  };
}

function schedulerState(schedule) {
  if (!schedule) return null;
  return {
    fsrsState: schedule.fsrsState,
    dueAtUtc: schedule.dueAtUtc,
    lastReviewedAtUtc: schedule.lastReviewedAtUtc,
    stability: schedule.stability,
    difficulty: schedule.difficulty,
    elapsedDays: schedule.elapsedDays,
    scheduledDays: schedule.scheduledDays,
    reps: schedule.reps,
    lapses: schedule.lapses,
    step: schedule.step,
  };
}

module.exports = {
  integer,
  isoInstant,
  mapSchedule,
  parseJson,
  schedulerState,
  sha256,
};
