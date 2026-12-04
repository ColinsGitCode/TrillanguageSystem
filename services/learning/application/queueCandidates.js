'use strict';

const { itemMatchesScope } = require('../domain/planScope');
const { CONTRACT_VERSION, mergePlanningDiagnostics } = require('../planning/planningSignalProvider');
const { mapSchedule } = require('./learningSupport');

// Selects and orders the day's queue: the base candidate set first, then any
// planning-signal reordering, and the shape of a manually requested entry.

const MANUAL_INTENT_POLICY_VERSION = 'manual-intent-v1';

function buildQueueCandidates(
  rows,
  tagsByGeneration,
  scope,
  bounds,
  nowUtc,
  dailyNewLimit,
  dailyActionGoal = Number.MAX_SAFE_INTEGER,
  completedActions = 0,
  planningSignalProvider = null,
  tagSignalsByGeneration = new Map()
) {
  const nowMs = Date.parse(nowUtc);
  const startMs = Date.parse(bounds.startUtc);
  const endMs = Date.parse(bounds.endUtc);
  const due = [];
  const fresh = [];
  const rowsByStudyItem = new Map(rows.map((row) => [Number(row.study_item_id), row]));

  for (const row of rows) {
    if (!itemMatchesScope(row, scope, tagsByGeneration.get(Number(row.generation_id)) || new Set())) continue;
    const schedule = mapSchedule(row);
    if (!schedule) {
      fresh.push({
        studyItemId: Number(row.study_item_id),
        reason: 'new',
        bucket: 6,
        availableAtUtc: nowUtc,
        dueAtUtc: null,
        providerScore: null,
        explanation: {
          code: 'new',
          label: '新内容',
          provider: { id: 'base-policy', version: '1', score: null },
        },
      });
      continue;
    }
    const dueMs = Date.parse(schedule.dueAtUtc);
    if (!Number.isFinite(dueMs) || dueMs >= endMs) continue;
    const recentlyFailed = Number(row.last_rating || 0) === 1 || Number(row.last_rating || 0) === 2;
    const overdue = dueMs < startMs;
    const bucket = overdue ? (recentlyFailed ? 1 : 2) : (recentlyFailed ? 3 : 4);
    due.push({
      studyItemId: Number(row.study_item_id),
      reason: overdue ? (recentlyFailed ? 'overdue-recent-failure' : 'overdue')
        : (recentlyFailed ? 'due-today-recent-failure' : 'due-today'),
      bucket,
      availableAtUtc: schedule.dueAtUtc,
      dueAtUtc: schedule.dueAtUtc,
      providerScore: null,
      explanation: {
        code: overdue ? 'overdue' : 'due-today',
        label: overdue ? '已逾期' : '今日到期',
        recentlyFailed,
        provider: { id: 'base-policy', version: '1', score: null },
      },
    });
  }

  const compare = (a, b) => a.bucket - b.bucket
    || String(a.availableAtUtc || '').localeCompare(String(b.availableAtUtc || ''))
    || String(a.dueAtUtc || '9999').localeCompare(String(b.dueAtUtc || '9999'))
    || a.studyItemId - b.studyItemId;
  due.sort(compare);
  fresh.sort((a, b) => a.studyItemId - b.studyItemId);
  const remainingGoalSlots = Math.max(0, dailyActionGoal - completedActions - due.length);
  const selectedFresh = fresh.slice(0, Math.min(dailyNewLimit, remainingGoalSlots));
  const entries = [...due, ...selectedFresh];
  const providerDiagnostics = planningSignalProvider?.createDiagnostics?.() || {};
  for (const entry of entries) {
    if (!planningSignalProvider) continue;
    const row = rowsByStudyItem.get(entry.studyItemId);
    const evaluation = planningSignalProvider.evaluate({
      studyItemId: entry.studyItemId,
      generationId: Number(row.generation_id),
      unitKind: row.unit_kind,
      cardType: row.card_type,
      generationDate: row.generation_date,
      folderName: row.folder_name,
      sourceTitle: row.source_title,
      tags: tagSignalsByGeneration.get(Number(row.generation_id)) || [],
      reviewEvidence: {
        lastRating: row.last_rating === null || row.last_rating === undefined ? null : Number(row.last_rating),
        reps: Number(row.reps || 0),
        lapses: Number(row.lapses || 0),
        difficulty: row.difficulty === null || row.difficulty === undefined ? null : Number(row.difficulty),
      },
    }, {
      reason: entry.reason,
      priorityBucket: entry.bucket,
      nowUtc,
      dayBounds: bounds,
    });
    mergePlanningDiagnostics(providerDiagnostics, evaluation.diagnostics);
    if (evaluation.score === null) continue;
    entry.providerScore = evaluation.score;
    entry.explanation.provider = {
      contractVersion: CONTRACT_VERSION,
      id: 'planning-signal-composite',
      version: '1',
      score: evaluation.score,
      sources: evaluation.signals,
    };
  }
  entries.sort((a, b) => a.bucket - b.bucket
    || String(a.availableAtUtc || '').localeCompare(String(b.availableAtUtc || ''))
    || String(a.dueAtUtc || '9999').localeCompare(String(b.dueAtUtc || '9999'))
    || Number(b.providerScore || 0) - Number(a.providerScore || 0)
    || a.studyItemId - b.studyItemId);
  return {
    entries,
    summary: {
      due: due.length,
      new: selectedFresh.length,
      newAvailable: fresh.length,
      deferredToday: due.filter((entry) => Date.parse(entry.availableAtUtc) > nowMs).length,
    },
    planning: {
      ...(planningSignalProvider?.describe?.() || { contractVersion: CONTRACT_VERSION, providers: [] }),
      diagnostics: providerDiagnostics,
    },
  };
}

function buildManualQueueEntry(row, bounds, nowUtc) {
  const schedule = mapSchedule(row);
  if (!schedule || !Number.isFinite(Date.parse(schedule.dueAtUtc))) return null;
  const dueMs = Date.parse(schedule.dueAtUtc);
  const startMs = Date.parse(bounds.startUtc);
  const endMs = Date.parse(bounds.endUtc);
  const recentlyFailed = Number(row.last_rating || 0) === 1 || Number(row.last_rating || 0) === 2;
  if (dueMs < endMs) {
    const overdue = dueMs < startMs;
    return {
      studyItemId: Number(row.study_item_id),
      reason: overdue ? (recentlyFailed ? 'overdue-recent-failure' : 'overdue')
        : (recentlyFailed ? 'due-today-recent-failure' : 'due-today'),
      bucket: overdue ? (recentlyFailed ? 1 : 2) : (recentlyFailed ? 3 : 4),
      availableAtUtc: schedule.dueAtUtc,
      dueAtUtc: schedule.dueAtUtc,
      explanation: {
        code: overdue ? 'overdue' : 'due-today',
        label: overdue ? '已逾期（手动加入）' : '今日到期（手动加入）',
        source: 'manual-intent',
        recentlyFailed,
        provider: { id: 'manual-intent', version: MANUAL_INTENT_POLICY_VERSION, score: null },
      },
    };
  }
  return {
    studyItemId: Number(row.study_item_id),
    reason: 'manual-lookup',
    bucket: 5,
    availableAtUtc: nowUtc,
    dueAtUtc: schedule.dueAtUtc,
    explanation: {
      code: 'manual-lookup',
      label: '本次额外加入',
      source: 'manual-intent',
      originalDueAtUtc: schedule.dueAtUtc,
      provider: { id: 'manual-intent', version: MANUAL_INTENT_POLICY_VERSION, score: null },
    },
  };
}

module.exports = {
  MANUAL_INTENT_POLICY_VERSION,
  buildManualQueueEntry,
  buildQueueCandidates,
};
