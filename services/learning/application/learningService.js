'use strict';

const { isSqliteBusyError } = require('../../storage/sqliteBusyRetry');
const { TsFsrsScheduler, stableJson } = require('../scheduling/tsFsrsScheduler');
const { DEFAULT_TIME_ZONE, dayBounds, learningDay, validateTimeZone } = require('../time/learningTime');
const { learningError } = require('../domain/learningErrors');
const { DEFAULT_SCOPE, itemMatchesScope, normalizeScope } = require('../domain/planScope');
const { createDefaultPlanningSignalProvider } = require('../planning/defaultPlanningSignalProvider');
const { integer, isoInstant, mapSchedule, parseJson, schedulerState, sha256 } = require('./learningSupport');
const {
  MANUAL_INTENT_POLICY_VERSION,
  buildManualQueueEntry,
  buildQueueCandidates,
} = require('./queueCandidates');
const { getLearningHistory } = require('./learningHistory');
const { getStudyItemView } = require('./studyItemView');

const DEFAULT_ACTION_GOAL = 20;
const DEFAULT_NEW_LIMIT = 5;
const MANUAL_INTENT_MAX_PER_DAY = 20;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/u;

class LearningService {
  constructor({
    db,
    scheduler = new TsFsrsScheduler(),
    planningSignalProvider = createDefaultPlanningSignalProvider(),
    annotationsEnabled = false,
    annotationService = null,
    textbookAnnotationService = null,
    pronunciationService = null,
    now = () => new Date().toISOString(),
    busyRetry,
  } = {}) {
    if (!db) throw new TypeError('LearningService requires a SQLite database');
    this.db = db;
    this.scheduler = scheduler;
    this.planningSignalProvider = planningSignalProvider;
    this.annotationsEnabled = Boolean(annotationsEnabled);
    this.annotationService = annotationService;
    this.textbookAnnotationService = textbookAnnotationService;
    this.pronunciationService = pronunciationService;
    this.now = now;
    this.busyRetry = busyRetry || ((operation) => operation());
  }

  _now() {
    return isoInstant(this.now(), 'server time');
  }

  _write(operation) {
    try {
      return this.busyRetry(() => this.db.transaction(operation)());
    } catch (error) {
      if (isSqliteBusyError(error)) {
        throw learningError('LEARNING_STORAGE_BUSY', 'Learning storage is busy; retry the complete request', 503);
      }
      throw error;
    }
  }

  _activeSessionRow() {
    return this.db.prepare("SELECT * FROM learning_sessions WHERE status = 'active' LIMIT 1").get() || null;
  }

  _assertNoActiveSession() {
    const active = this._activeSessionRow();
    if (active) {
      throw learningError(
        'LEARNING_ACTIVE_SESSION_CONFLICT',
        'End the active learning session before changing the plan',
        409,
        { sessionId: Number(active.id) }
      );
    }
  }

  _profileDto(row) {
    if (!row) {
      const description = this.scheduler.describe();
      return {
        persisted: false,
        timeZone: DEFAULT_TIME_ZONE,
        schedulerId: description.algorithmId,
        schedulerVersion: description.algorithmVersion,
        schedulerAdapter: description.adapterId,
        parametersHash: description.parametersHash,
        revision: 0,
      };
    }
    return {
      persisted: true,
      timeZone: row.time_zone,
      schedulerId: row.scheduler_id,
      schedulerVersion: row.scheduler_version,
      schedulerAdapter: row.scheduler_adapter,
      parametersHash: row.parameters_hash,
      revision: Number(row.revision),
      updatedAtUtc: row.updated_at_utc,
    };
  }

  _ensureProfile(nowUtc, requestedTimeZone = DEFAULT_TIME_ZONE) {
    const timeZone = validateTimeZone(requestedTimeZone);
    const existing = this.db.prepare('SELECT * FROM learning_profiles WHERE id = 1').get();
    const description = this.scheduler.describe();
    if (!existing) {
      this.db.prepare(`
        INSERT INTO learning_profiles(
          id, time_zone, scheduler_id, scheduler_version, scheduler_adapter,
          parameters_json, parameters_hash, revision, created_at_utc, updated_at_utc
        ) VALUES (1, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      `).run(
        timeZone,
        description.algorithmId,
        description.algorithmVersion,
        `${description.adapterId}@${description.adapterVersion}`,
        stableJson(description.parameters),
        description.parametersHash,
        nowUtc,
        nowUtc
      );
      return this.db.prepare('SELECT * FROM learning_profiles WHERE id = 1').get();
    }
    if (existing.time_zone !== timeZone) {
      this.db.prepare(`
        UPDATE learning_profiles
        SET time_zone = ?, revision = revision + 1, updated_at_utc = ?
        WHERE id = 1
      `).run(timeZone, nowUtc);
      this.db.prepare(`
        UPDATE learning_daily_queues
        SET status = 'superseded', updated_at_utc = ?
        WHERE status = 'ready'
      `).run(nowUtc);
    }
    return this.db.prepare('SELECT * FROM learning_profiles WHERE id = 1').get();
  }

  _planDto(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      status: row.status,
      scope: parseJson(row.scope_json, DEFAULT_SCOPE),
      dailyActionGoal: Number(row.daily_action_goal),
      dailyNewLimit: Number(row.daily_new_limit),
      revision: Number(row.revision),
      createdAtUtc: row.created_at_utc,
      updatedAtUtc: row.updated_at_utc,
    };
  }

  _candidateRows() {
    return this.db.prepare(`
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

  _tagsByGeneration(rows) {
    return this._tagDataByGeneration(rows).keys;
  }

  _tagDataByGeneration(rows) {
    const ids = [...new Set(rows.map((row) => Number(row.generation_id)))];
    const keys = new Map(ids.map((id) => [id, new Set()]));
    const signals = new Map(ids.map((id) => [id, []]));
    if (!ids.length) return { keys, signals };
    const tags = this.db.prepare(`
      SELECT generation_id, namespace, value, normalized_value, source,
             rule_version, rule_key, evidence_json
      FROM card_tags
      WHERE status = 'active' AND generation_id IN (${ids.map(() => '?').join(',')})
      ORDER BY generation_id, namespace, normalized_value
    `).all(...ids);
    for (const tag of tags) {
      const generationId = Number(tag.generation_id);
      keys.get(generationId)?.add(`${tag.namespace}:${String(tag.normalized_value).toLowerCase()}`);
      signals.get(generationId)?.push({
        namespace: tag.namespace,
        value: tag.value,
        normalizedValue: String(tag.normalized_value).toLowerCase(),
        source: tag.source,
        ruleVersion: tag.rule_version,
        ruleKey: tag.rule_key,
        evidence: parseJson(tag.evidence_json, null),
      });
    }
    return { keys, signals };
  }

  _scopePreview(scope) {
    const rows = this._candidateRows();
    const tags = this._tagsByGeneration(rows);
    const matching = rows.filter((row) => itemMatchesScope(row, scope, tags.get(Number(row.generation_id)) || new Set()));
    const byKind = {};
    for (const row of matching) byKind[row.unit_kind] = (byKind[row.unit_kind] || 0) + 1;
    return {
      generationCount: new Set(matching.map((row) => Number(row.generation_id))).size,
      studyItemCount: matching.length,
      byKind,
    };
  }

  _admissionSummary() {
    const rows = this.db.prepare(`
      SELECT status, COUNT(*) AS count
      FROM learning_source_admissions
      GROUP BY status
    `).all();
    return Object.fromEntries(rows.map((row) => [row.status, Number(row.count)]));
  }

  previewPlan(input = {}) {
    const scope = normalizeScope(input.scope || DEFAULT_SCOPE);
    const plan = this.db.prepare('SELECT revision FROM learning_plans WHERE id = 1').get() || null;
    const profile = this.db.prepare('SELECT revision FROM learning_profiles WHERE id = 1').get() || null;
    return {
      scope,
      scopePreview: this._scopePreview(scope),
      admissionSummary: this._admissionSummary(),
      planRevision: Number(plan?.revision || 0),
      profileRevision: Number(profile?.revision || 0),
    };
  }

  getScopeOptions() {
    const rows = this._candidateRows();
    const generationIds = [...new Set(rows.map((row) => Number(row.generation_id)))];
    const tags = generationIds.length ? this.db.prepare(`
      SELECT namespace, normalized_value AS value, COUNT(DISTINCT generation_id) AS generation_count
      FROM card_tags
      WHERE status = 'active' AND generation_id IN (${generationIds.map(() => '?').join(',')})
      GROUP BY namespace, normalized_value
      ORDER BY namespace, generation_count DESC, normalized_value
    `).all(...generationIds) : [];
    const dates = rows.length ? this.db.prepare(`
      SELECT MIN(generation_date) AS min_date, MAX(generation_date) AS max_date
      FROM generations
      WHERE id IN (${generationIds.map(() => '?').join(',')})
    `).get(...generationIds) : { min_date: null, max_date: null };
    const textbookTracks = this.db.prepare(`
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
    return {
      dateRange: { min: dates?.min_date || null, max: dates?.max_date || null },
      tags: tags.map((row) => ({
        namespace: row.namespace,
        value: row.value,
        generationCount: Number(row.generation_count),
      })),
      textbookTracks: textbookTracks.map((row) => ({
        id: Number(row.id),
        trackNumber: Number(row.track_number),
        title: row.title,
        status: row.status,
        courseKey: row.course_key,
        courseTitle: row.course_title,
        studyItemCount: Number(row.study_item_count || 0),
      })),
    };
  }

  getPlan() {
    const plan = this.db.prepare('SELECT * FROM learning_plans WHERE id = 1').get() || null;
    const profile = this.db.prepare('SELECT * FROM learning_profiles WHERE id = 1').get() || null;
    const scope = plan ? parseJson(plan.scope_json, DEFAULT_SCOPE) : normalizeScope(DEFAULT_SCOPE);
    return {
      plan: this._planDto(plan),
      profile: this._profileDto(profile),
      scopePreview: this._scopePreview(scope),
      admissionSummary: this._admissionSummary(),
      defaults: { dailyActionGoal: DEFAULT_ACTION_GOAL, dailyNewLimit: DEFAULT_NEW_LIMIT, scope: normalizeScope(DEFAULT_SCOPE) },
    };
  }

  putPlan(input = {}) {
    const scope = normalizeScope(input.scope || DEFAULT_SCOPE);
    const dailyActionGoal = integer(input.dailyActionGoal ?? DEFAULT_ACTION_GOAL, 'dailyActionGoal', { min: 5, max: 100 });
    const dailyNewLimit = integer(input.dailyNewLimit ?? DEFAULT_NEW_LIMIT, 'dailyNewLimit', { min: 0, max: 50 });
    const expectedRevision = integer(input.expectedRevision ?? 0, 'expectedRevision', { min: 0 });
    const timeZone = validateTimeZone(input.timeZone || DEFAULT_TIME_ZONE);
    const nowUtc = this._now();

    this._write(() => {
      this._assertNoActiveSession();
      const existing = this.db.prepare('SELECT * FROM learning_plans WHERE id = 1').get();
      const actualRevision = existing ? Number(existing.revision) : 0;
      if (actualRevision !== expectedRevision) {
        throw learningError(
          'LEARNING_PLAN_REVISION_CONFLICT',
          'The learning plan changed; reload it before saving',
          409,
          { expectedRevision, actualRevision }
        );
      }
      this._ensureProfile(nowUtc, timeZone);
      if (!existing) {
        this.db.prepare(`
          INSERT INTO learning_plans(
            id, status, scope_json, daily_action_goal, daily_new_limit,
            revision, created_at_utc, updated_at_utc
          ) VALUES (1, 'active', ?, ?, ?, 1, ?, ?)
        `).run(stableJson(scope), dailyActionGoal, dailyNewLimit, nowUtc, nowUtc);
      } else {
        this.db.prepare(`
          UPDATE learning_plans
          SET status = 'active', scope_json = ?, daily_action_goal = ?, daily_new_limit = ?,
              revision = revision + 1, updated_at_utc = ?
          WHERE id = 1
        `).run(stableJson(scope), dailyActionGoal, dailyNewLimit, nowUtc);
      }
      this.db.prepare(`
        UPDATE learning_daily_queues
        SET status = 'superseded', updated_at_utc = ?
        WHERE status = 'ready'
      `).run(nowUtc);
    });
    return this.getPlan();
  }

  setPlanStatus(status) {
    if (!['active', 'paused'].includes(status)) throw new TypeError('Unsupported plan status');
    const nowUtc = this._now();
    this._write(() => {
      this._assertNoActiveSession();
      const existing = this.db.prepare('SELECT * FROM learning_plans WHERE id = 1').get();
      if (!existing) throw learningError('LEARNING_PLAN_REQUIRED', 'Create a learning plan first', 404);
      if (existing.status === status) return;
      this.db.prepare(`
        UPDATE learning_plans SET status = ?, revision = revision + 1, updated_at_utc = ? WHERE id = 1
      `).run(status, nowUtc);
      this.db.prepare(`
        UPDATE learning_daily_queues SET status = 'superseded', updated_at_utc = ? WHERE status = 'ready'
      `).run(nowUtc);
    });
    return this.getPlan();
  }

  _queueProgress(queueId) {
    const counts = this.db.prepare(`
      SELECT status, COUNT(*) AS count FROM learning_queue_entries
      WHERE queue_id = ? GROUP BY status
    `).all(queueId);
    const byStatus = Object.fromEntries(counts.map((row) => [row.status, Number(row.count)]));
    const total = Object.values(byStatus).reduce((sum, value) => sum + value, 0);
    const queue = this.db.prepare(`
      SELECT q.*, p.daily_action_goal FROM learning_daily_queues q
      JOIN learning_plans p ON p.id = q.plan_id WHERE q.id = ?
    `).get(queueId);
    const actionCount = queue ? Number(this.db.prepare(`
      SELECT COUNT(*) AS count FROM learning_review_events
      WHERE learning_day = ? AND time_zone = ?
    `).get(queue.learning_day, queue.time_zone).count) : 0;
    return {
      total,
      byStatus,
      actionCount,
      actionGoal: Number(queue?.daily_action_goal || 0),
      goalReached: Boolean(queue && actionCount >= Number(queue.daily_action_goal)),
    };
  }

  _queueDto(row, { includeEntries = true } = {}) {
    if (!row) return null;
    const dto = {
      id: Number(row.id),
      planId: Number(row.plan_id),
      learningDay: row.learning_day,
      timeZone: row.time_zone,
      planRevision: Number(row.plan_revision),
      profileRevision: Number(row.profile_revision),
      status: row.status,
      snapshot: parseJson(row.snapshot_json, {}),
      progress: this._queueProgress(Number(row.id)),
      createdAtUtc: row.created_at_utc,
      updatedAtUtc: row.updated_at_utc,
    };
    if (includeEntries) {
      dto.entries = this.db.prepare(`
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
      `).all(row.id).map((entry) => this._entryDto(entry));
    }
    return dto;
  }

  _entryDto(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      studyItemId: Number(row.study_item_id),
      reason: row.reason,
      bucket: Number(row.bucket),
      providerScore: row.provider_score,
      explanation: parseJson(row.explanation_json, {}),
      availableAtUtc: row.available_at_utc,
      dueAtUtc: row.due_at_utc,
      status: row.status,
      attempts: Number(row.attempts),
      lastEventId: row.last_event_id ? Number(row.last_event_id) : null,
      itemSummary: row.unit_kind ? {
        unitKind: row.unit_kind,
        unitKey: row.unit_key,
        title: row.source_title,
        cardType: row.card_type,
      } : null,
    };
  }

  _manualIntentDto(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      intentKey: row.intent_key,
      planId: Number(row.plan_id),
      learningDay: row.learning_day,
      timeZone: row.time_zone,
      queueId: Number(row.queue_id),
      queueEntryId: Number(row.queue_entry_id),
      studyItemId: Number(row.study_item_id),
      policyVersion: row.policy_version,
      status: row.status,
      completionReviewEventId: row.completion_review_event_id
        ? Number(row.completion_review_event_id)
        : null,
      createdAtUtc: row.created_at_utc,
      updatedAtUtc: row.updated_at_utc,
      completedAtUtc: row.completed_at_utc,
      expiredAtUtc: row.expired_at_utc,
      cancelledAtUtc: row.cancelled_at_utc,
    };
  }

  _manualIntentCapacity(planId, learningDay, dailyActionGoal) {
    const limit = Math.min(Number(dailyActionGoal), MANUAL_INTENT_MAX_PER_DAY);
    const used = Number(this.db.prepare(`
      SELECT COUNT(*) AS count
      FROM learning_manual_queue_intents
      WHERE plan_id = ? AND learning_day = ? AND status <> 'cancelled'
    `).get(planId, learningDay).count);
    return { policyVersion: MANUAL_INTENT_POLICY_VERSION, limit, used, remaining: Math.max(0, limit - used) };
  }

  _expireManualIntents(learningDayValue, nowUtc) {
    this.db.prepare(`
      UPDATE learning_manual_queue_intents
      SET status = 'expired', expired_at_utc = ?, updated_at_utc = ?
      WHERE status = 'active' AND learning_day < ?
    `).run(nowUtc, nowUtc, learningDayValue);
  }

  ensureTodayQueue() {
    const nowUtc = this._now();
    let queueId;
    this._write(() => {
      const plan = this.db.prepare('SELECT * FROM learning_plans WHERE id = 1').get();
      if (!plan) throw learningError('LEARNING_PLAN_REQUIRED', 'Create a learning plan first', 404);
      if (plan.status !== 'active') throw learningError('LEARNING_PLAN_PAUSED', 'Resume the learning plan before creating a queue', 409);
      const currentProfile = this.db.prepare('SELECT * FROM learning_profiles WHERE id = 1').get();
      const profile = this._ensureProfile(nowUtc, currentProfile?.time_zone || DEFAULT_TIME_ZONE);
      const day = learningDay(nowUtc, profile.time_zone);
      this._expireManualIntents(day, nowUtc);
      const existing = this.db.prepare(`
        SELECT * FROM learning_daily_queues
        WHERE plan_id = 1 AND learning_day = ? AND plan_revision = ? AND profile_revision = ?
      `).get(day, plan.revision, profile.revision);
      if (existing) {
        queueId = Number(existing.id);
        return;
      }
      const scope = normalizeScope(parseJson(plan.scope_json, DEFAULT_SCOPE));
      const rows = this._candidateRows();
      const tagData = this._tagDataByGeneration(rows);
      const bounds = dayBounds(day, profile.time_zone);
      const completedActions = Number(this.db.prepare(`
        SELECT COUNT(*) AS count FROM learning_review_events
        WHERE learning_day = ? AND time_zone = ?
      `).get(day, profile.time_zone).count);
      const selection = buildQueueCandidates(
        rows,
        tagData.keys,
        scope,
        bounds,
        nowUtc,
        Number(plan.daily_new_limit),
        Number(plan.daily_action_goal),
        completedActions,
        this.planningSignalProvider,
        tagData.signals
      );
      this.db.prepare(`
        UPDATE learning_daily_queues SET status = 'superseded', updated_at_utc = ?
        WHERE plan_id = 1 AND learning_day = ? AND status = 'ready'
      `).run(nowUtc, day);
      const snapshot = {
        version: 2,
        scope,
        summary: selection.summary,
        dailyActionGoal: Number(plan.daily_action_goal),
        dailyNewLimit: Number(plan.daily_new_limit),
        completedActionsBeforeBuild: completedActions,
        planning: selection.planning,
        builtAtUtc: nowUtc,
      };
      const result = this.db.prepare(`
        INSERT INTO learning_daily_queues(
          plan_id, learning_day, time_zone, plan_revision, profile_revision,
          status, snapshot_json, created_at_utc, updated_at_utc
        ) VALUES (1, ?, ?, ?, ?, 'ready', ?, ?, ?)
      `).run(day, profile.time_zone, plan.revision, profile.revision, stableJson(snapshot), nowUtc, nowUtc);
      queueId = Number(result.lastInsertRowid);
      const insert = this.db.prepare(`
        INSERT INTO learning_queue_entries(
          queue_id, study_item_id, reason, bucket, provider_score, explanation_json,
          available_at_utc, due_at_utc, status, attempts, created_at_utc, updated_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)
      `);
      for (const entry of selection.entries) {
        insert.run(
          queueId,
          entry.studyItemId,
          entry.reason,
          entry.bucket,
          entry.providerScore,
          stableJson(entry.explanation),
          entry.availableAtUtc,
          entry.dueAtUtc,
          nowUtc,
          nowUtc
        );
      }
    });
    return this._queueDto(this.db.prepare('SELECT * FROM learning_daily_queues WHERE id = ?').get(queueId));
  }

  getTodayQueue() {
    const plan = this.db.prepare('SELECT * FROM learning_plans WHERE id = 1').get();
    const profile = this.db.prepare('SELECT * FROM learning_profiles WHERE id = 1').get();
    if (!plan || !profile) return { queue: null, emptyReason: 'not-created' };
    const day = learningDay(this._now(), profile.time_zone);
    const row = this.db.prepare(`
      SELECT * FROM learning_daily_queues
      WHERE plan_id = 1 AND learning_day = ? AND plan_revision = ? AND profile_revision = ?
      ORDER BY id DESC LIMIT 1
    `).get(day, plan.revision, profile.revision);
    return row ? { queue: this._queueDto(row) } : { queue: null, emptyReason: 'not-ensured' };
  }

  getTodayManualQueueIntents() {
    const plan = this.db.prepare('SELECT * FROM learning_plans WHERE id = 1').get();
    const profile = this.db.prepare('SELECT * FROM learning_profiles WHERE id = 1').get();
    if (!plan || !profile) {
      return {
        intents: [],
        capacity: { policyVersion: MANUAL_INTENT_POLICY_VERSION, limit: 0, used: 0, remaining: 0 },
        emptyReason: 'not-created',
      };
    }
    const day = learningDay(this._now(), profile.time_zone);
    const rows = this.db.prepare(`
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
    `).all(plan.id, day);
    return {
      intents: rows.map((row) => ({
        ...this._manualIntentDto(row),
        entry: this._entryDto({
          ...row,
          id: row.queue_entry_id,
          study_item_id: row.study_item_id,
          status: row.entry_status,
        }),
      })),
      capacity: this._manualIntentCapacity(Number(plan.id), day, Number(plan.daily_action_goal)),
    };
  }

  addManualQueueIntent(input = {}) {
    const studyItemId = integer(input.studyItemId, 'studyItemId', { min: 1 });
    const intentKey = String(input.intentKey || '').trim();
    if (!IDEMPOTENCY_KEY_PATTERN.test(intentKey)) {
      throw learningError('LEARNING_INVALID_REQUEST', 'intentKey must be 8-128 safe characters', 400);
    }
    if (input.confirmed !== true) {
      throw learningError('LEARNING_MANUAL_INTENT_INELIGIBLE', 'Explicit confirmation is required', 409);
    }
    const requestHash = sha256(stableJson({
      studyItemId,
      confirmed: true,
      policyVersion: MANUAL_INTENT_POLICY_VERSION,
    }));
    const existingByKey = this.db.prepare(
      'SELECT * FROM learning_manual_queue_intents WHERE intent_key = ?'
    ).get(intentKey);
    if (existingByKey) {
      if (existingByKey.request_hash !== requestHash) {
        throw learningError('LEARNING_IDEMPOTENCY_CONFLICT', 'The intent key was used for a different request', 409);
      }
      const entry = this.db.prepare('SELECT * FROM learning_queue_entries WHERE id = ?')
        .get(existingByKey.queue_entry_id);
      const plan = this.db.prepare('SELECT * FROM learning_plans WHERE id = ?').get(existingByKey.plan_id);
      return {
        idempotent: true,
        reused: false,
        alreadyQueued: false,
        intent: this._manualIntentDto(existingByKey),
        entry: this._entryDto(entry),
        capacity: this._manualIntentCapacity(
          Number(existingByKey.plan_id),
          existingByKey.learning_day,
          Number(plan?.daily_action_goal || MANUAL_INTENT_MAX_PER_DAY)
        ),
      };
    }

    const ensuredQueue = this.ensureTodayQueue();
    const nowUtc = this._now();
    let result;
    this._write(() => {
      const plan = this.db.prepare('SELECT * FROM learning_plans WHERE id = 1').get();
      const profile = this.db.prepare('SELECT * FROM learning_profiles WHERE id = 1').get();
      if (!plan || plan.status !== 'active' || !profile) {
        throw learningError('LEARNING_MANUAL_INTENT_INELIGIBLE', 'An active learning plan and profile are required', 409);
      }
      const day = learningDay(nowUtc, profile.time_zone);
      this._expireManualIntents(day, nowUtc);
      const queue = this.db.prepare('SELECT * FROM learning_daily_queues WHERE id = ?').get(ensuredQueue.id);
      if (!queue
        || queue.learning_day !== day
        || Number(queue.plan_revision) !== Number(plan.revision)
        || Number(queue.profile_revision) !== Number(profile.revision)) {
        throw learningError('LEARNING_QUEUE_REVISION_CONFLICT', 'Today\'s queue changed; reload before adding the item', 409);
      }
      const activeSession = this._activeSessionRow();
      if (activeSession && Number(activeSession.queue_id) !== Number(queue.id)) {
        throw learningError(
          'LEARNING_ACTIVE_SESSION_CONFLICT',
          'The active session belongs to a different queue',
          409,
          { sessionId: Number(activeSession.id), queueId: Number(activeSession.queue_id) }
        );
      }

      const itemRow = this._candidateRows().find((row) => Number(row.study_item_id) === studyItemId);
      if (!itemRow || itemRow.schedule_version === null || itemRow.schedule_version === undefined) {
        throw learningError(
          'LEARNING_MANUAL_INTENT_INELIGIBLE',
          'Only active, admitted, already-scheduled Study Items can be added',
          409,
          { studyItemId }
        );
      }
      const reviewedToday = this.db.prepare(`
        SELECT id FROM learning_review_events
        WHERE study_item_id = ? AND learning_day = ? AND time_zone = ?
        LIMIT 1
      `).get(studyItemId, day, profile.time_zone);
      if (reviewedToday) {
        throw learningError(
          'LEARNING_MANUAL_INTENT_ALREADY_REVIEWED_TODAY',
          'This Study Item was already reviewed today',
          409,
          { reviewEventId: Number(reviewedToday.id) }
        );
      }

      const existingIntent = this.db.prepare(`
        SELECT * FROM learning_manual_queue_intents
        WHERE plan_id = ? AND learning_day = ? AND study_item_id = ?
      `).get(plan.id, day, studyItemId);
      if (existingIntent) {
        const existingEntry = this.db.prepare('SELECT * FROM learning_queue_entries WHERE id = ?')
          .get(existingIntent.queue_entry_id);
        result = {
          idempotent: false,
          reused: true,
          alreadyQueued: false,
          intent: this._manualIntentDto(existingIntent),
          entry: this._entryDto(existingEntry),
          capacity: this._manualIntentCapacity(Number(plan.id), day, Number(plan.daily_action_goal)),
        };
        return;
      }

      const queueEntry = this.db.prepare(`
        SELECT * FROM learning_queue_entries WHERE queue_id = ? AND study_item_id = ?
      `).get(queue.id, studyItemId);
      if (queueEntry) {
        result = {
          idempotent: false,
          reused: false,
          alreadyQueued: true,
          intent: null,
          entry: this._entryDto(queueEntry),
          capacity: this._manualIntentCapacity(Number(plan.id), day, Number(plan.daily_action_goal)),
        };
        return;
      }

      const capacity = this._manualIntentCapacity(Number(plan.id), day, Number(plan.daily_action_goal));
      if (capacity.remaining <= 0) {
        throw learningError(
          'LEARNING_MANUAL_INTENT_LIMIT_REACHED',
          'The daily manual-learning limit has been reached',
          409,
          capacity
        );
      }
      const entry = buildManualQueueEntry(itemRow, dayBounds(day, profile.time_zone), nowUtc);
      if (!entry) {
        throw learningError('LEARNING_MANUAL_INTENT_INELIGIBLE', 'The saved schedule is invalid', 409);
      }
      const insertedEntry = this.db.prepare(`
        INSERT INTO learning_queue_entries(
          queue_id, study_item_id, reason, bucket, provider_score, explanation_json,
          available_at_utc, due_at_utc, status, attempts, created_at_utc, updated_at_utc
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 'pending', 0, ?, ?)
      `).run(
        queue.id,
        studyItemId,
        entry.reason,
        entry.bucket,
        stableJson(entry.explanation),
        entry.availableAtUtc,
        entry.dueAtUtc,
        nowUtc,
        nowUtc
      );
      const queueEntryId = Number(insertedEntry.lastInsertRowid);
      const insertedIntent = this.db.prepare(`
        INSERT INTO learning_manual_queue_intents(
          intent_key, request_hash, plan_id, learning_day, time_zone,
          queue_id, queue_entry_id, study_item_id, policy_version, status,
          created_at_utc, updated_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
      `).run(
        intentKey,
        requestHash,
        plan.id,
        day,
        profile.time_zone,
        queue.id,
        queueEntryId,
        studyItemId,
        MANUAL_INTENT_POLICY_VERSION,
        nowUtc,
        nowUtc
      );
      this.db.prepare(`
        UPDATE learning_daily_queues SET status = ?, updated_at_utc = ? WHERE id = ?
      `).run(activeSession ? 'active' : 'ready', nowUtc, queue.id);
      if (activeSession && !activeSession.current_entry_id) {
        this._activateNext(Number(activeSession.id), Number(queue.id), nowUtc);
      }
      const intentRow = this.db.prepare('SELECT * FROM learning_manual_queue_intents WHERE id = ?')
        .get(insertedIntent.lastInsertRowid);
      const entryRow = this.db.prepare('SELECT * FROM learning_queue_entries WHERE id = ?').get(queueEntryId);
      result = {
        idempotent: false,
        reused: false,
        alreadyQueued: false,
        intent: this._manualIntentDto(intentRow),
        entry: this._entryDto(entryRow),
        capacity: this._manualIntentCapacity(Number(plan.id), day, Number(plan.daily_action_goal)),
      };
    });
    return result;
  }

  addGenerationToToday(input = {}) {
    const generationId = integer(input.generationId, 'generationId', { min: 1 });
    const requestKey = String(input.requestKey || '').trim();
    if (!IDEMPOTENCY_KEY_PATTERN.test(requestKey) || requestKey.length > 96) {
      throw learningError('LEARNING_INVALID_REQUEST', 'requestKey must be 8-96 safe characters', 400);
    }
    const items = this.db.prepare(`
      SELECT item.id,
             CASE WHEN schedule.study_item_id IS NULL THEN 0 ELSE 1 END AS already_scheduled
      FROM study_items item
      LEFT JOIN learning_schedule_states schedule ON schedule.study_item_id = item.id
      WHERE item.generation_id = ? AND item.lifecycle = 'active'
      ORDER BY item.id
    `).all(generationId);
    const outcomes = [];
    for (const item of items) {
      if (!item.already_scheduled) {
        outcomes.push({
          studyItemId: Number(item.id),
          status: 'plan-controlled',
          code: 'LEARNING_MANUAL_INTENT_FRESH_ITEM',
        });
        continue;
      }
      try {
        const result = this.addManualQueueIntent({
          intentKey: `${requestKey}:item:${item.id}`,
          studyItemId: Number(item.id),
          confirmed: true,
        });
        outcomes.push({
          studyItemId: Number(item.id),
          status: result.alreadyQueued ? 'already-queued' : result.reused ? 'reused' : 'queued',
          queueEntryId: Number(result.entry?.id || 0) || null,
        });
      } catch (error) {
        outcomes.push({
          studyItemId: Number(item.id),
          status: 'not-queued',
          code: error?.code || 'LEARNING_MANUAL_INTENT_INELIGIBLE',
        });
      }
    }
    const queuedStatuses = new Set(['queued', 'reused', 'already-queued']);
    return {
      generationId,
      total: items.length,
      eligible: items.filter((item) => Boolean(item.already_scheduled)).length,
      queued: outcomes.filter((item) => queuedStatuses.has(item.status)).length,
      planControlled: outcomes.filter((item) => item.status === 'plan-controlled').length,
      outcomes,
    };
  }

  _nextEntry(queueId, nowUtc) {
    return this.db.prepare(`
      SELECT * FROM learning_queue_entries
      WHERE queue_id = ? AND status IN ('pending', 'deferred')
        AND (available_at_utc IS NULL OR available_at_utc <= ?)
      ORDER BY bucket, COALESCE(available_at_utc, ''), COALESCE(due_at_utc, ''),
               COALESCE(provider_score, 0) DESC, study_item_id
      LIMIT 1
    `).get(queueId, nowUtc) || null;
  }

  _nextAvailableAt(queueId) {
    return this.db.prepare(`
      SELECT MIN(available_at_utc) AS value FROM learning_queue_entries
      WHERE queue_id = ? AND status IN ('pending', 'deferred')
    `).get(queueId).value || null;
  }

  _sessionDto(row) {
    if (!row) return null;
    const current = row.current_entry_id
      ? this.db.prepare('SELECT * FROM learning_queue_entries WHERE id = ?').get(row.current_entry_id)
      : null;
    return {
      id: Number(row.id),
      queueId: Number(row.queue_id),
      status: row.status,
      currentEntry: this._entryDto(current),
      revealedEntryId: row.revealed_entry_id ? Number(row.revealed_entry_id) : null,
      revealedAtUtc: row.revealed_at_utc,
      nextAvailableAtUtc: current ? null : this._nextAvailableAt(Number(row.queue_id)),
      startedAtUtc: row.started_at_utc,
      lastActivityAtUtc: row.last_activity_at_utc,
      endedAtUtc: row.ended_at_utc,
      queueProgress: this._queueProgress(Number(row.queue_id)),
      reviewSummary: this._sessionReviewSummary(Number(row.id)),
    };
  }

  _sessionReviewSummary(sessionId) {
    const rows = this.db.prepare(`
      SELECT rating, COUNT(*) AS count
      FROM learning_review_events
      WHERE session_id = ?
      GROUP BY rating
    `).all(sessionId);
    const byRating = { 1: 0, 2: 0, 3: 0, 4: 0 };
    for (const row of rows) byRating[Number(row.rating)] = Number(row.count);
    return {
      total: Object.values(byRating).reduce((sum, count) => sum + count, 0),
      byRating,
    };
  }

  _activateNext(sessionId, queueId, nowUtc) {
    const next = this._nextEntry(queueId, nowUtc);
    if (next) {
      this.db.prepare(`UPDATE learning_queue_entries SET status = 'active', updated_at_utc = ? WHERE id = ?`)
        .run(nowUtc, next.id);
      this.db.prepare(`
        UPDATE learning_sessions
        SET current_entry_id = ?, revealed_entry_id = NULL, revealed_at_utc = NULL,
            last_activity_at_utc = ? WHERE id = ?
      `).run(next.id, nowUtc, sessionId);
      return this.db.prepare('SELECT * FROM learning_queue_entries WHERE id = ?').get(next.id);
    }
    this.db.prepare(`
      UPDATE learning_sessions
      SET current_entry_id = NULL, revealed_entry_id = NULL, revealed_at_utc = NULL,
          last_activity_at_utc = ? WHERE id = ?
    `).run(nowUtc, sessionId);
    return null;
  }

  getActiveSession() {
    const row = this._activeSessionRow();
    return { session: this._sessionDto(row) };
  }

  startSession(input = {}) {
    const nowUtc = this._now();
    let sessionId = null;
    let resumed = false;
    this._write(() => {
      const active = this._activeSessionRow();
      if (active) {
        sessionId = Number(active.id);
        resumed = true;
        if (!active.current_entry_id) this._activateNext(sessionId, Number(active.queue_id), nowUtc);
        return;
      }
      let queue;
      if (input.queueId !== undefined) {
        const queueId = integer(input.queueId, 'queueId', { min: 1 });
        queue = this.db.prepare('SELECT * FROM learning_daily_queues WHERE id = ?').get(queueId);
      } else {
        const plan = this.db.prepare('SELECT * FROM learning_plans WHERE id = 1').get();
        const profile = this.db.prepare('SELECT * FROM learning_profiles WHERE id = 1').get();
        if (plan && profile) {
          const day = learningDay(nowUtc, profile.time_zone);
          queue = this.db.prepare(`
            SELECT * FROM learning_daily_queues
            WHERE plan_id = 1 AND learning_day = ? AND plan_revision = ? AND profile_revision = ?
            ORDER BY id DESC LIMIT 1
          `).get(day, plan.revision, profile.revision);
        }
      }
      if (!queue) throw learningError('LEARNING_QUEUE_NOT_FOUND', 'Ensure today\'s queue before starting a session', 404);
      if (!['ready', 'active'].includes(queue.status)) {
        throw learningError('LEARNING_QUEUE_NOT_AVAILABLE', 'The selected queue is not available', 409);
      }
      const unfinished = Number(this.db.prepare(`
        SELECT COUNT(*) AS count FROM learning_queue_entries
        WHERE queue_id = ? AND status IN ('pending', 'deferred', 'skipped', 'active')
      `).get(queue.id).count);
      if (unfinished === 0) {
        this.db.prepare(`UPDATE learning_daily_queues SET status = 'completed', updated_at_utc = ? WHERE id = ?`)
          .run(nowUtc, queue.id);
        return;
      }
      this.db.prepare(`
        UPDATE learning_queue_entries SET status = 'pending', updated_at_utc = ?
        WHERE queue_id = ? AND status IN ('skipped', 'active')
      `).run(nowUtc, queue.id);
      const inserted = this.db.prepare(`
        INSERT INTO learning_sessions(
          queue_id, status, current_entry_id, started_at_utc, last_activity_at_utc
        ) VALUES (?, 'active', NULL, ?, ?)
      `).run(queue.id, nowUtc, nowUtc);
      sessionId = Number(inserted.lastInsertRowid);
      this.db.prepare(`UPDATE learning_daily_queues SET status = 'active', updated_at_utc = ? WHERE id = ?`)
        .run(nowUtc, queue.id);
      this._activateNext(sessionId, Number(queue.id), nowUtc);
    });
    const row = sessionId ? this.db.prepare('SELECT * FROM learning_sessions WHERE id = ?').get(sessionId) : null;
    return { session: this._sessionDto(row), resumed, empty: !row };
  }

  _requireActiveSession(sessionId) {
    const id = integer(sessionId, 'sessionId', { min: 1 });
    const row = this.db.prepare('SELECT * FROM learning_sessions WHERE id = ?').get(id);
    if (!row || row.status !== 'active') {
      throw learningError('LEARNING_SESSION_NOT_ACTIVE', 'The learning session is not active', 409, { sessionId: id });
    }
    return row;
  }

  reveal(sessionId, input = {}) {
    const queueEntryId = integer(input.queueEntryId, 'queueEntryId', { min: 1 });
    const nowUtc = this._now();
    this._write(() => {
      const session = this._requireActiveSession(sessionId);
      if (Number(session.current_entry_id) !== queueEntryId) {
        throw learningError('LEARNING_SESSION_NOT_ACTIVE', 'The queue entry is not current in this session', 409);
      }
      this.db.prepare(`
        UPDATE learning_sessions
        SET revealed_entry_id = ?, revealed_at_utc = ?, last_activity_at_utc = ?
        WHERE id = ?
      `).run(queueEntryId, nowUtc, nowUtc, session.id);
    });
    return { session: this._sessionDto(this.db.prepare('SELECT * FROM learning_sessions WHERE id = ?').get(sessionId)) };
  }

  skip(sessionId, input = {}) {
    const queueEntryId = integer(input.queueEntryId, 'queueEntryId', { min: 1 });
    const nowUtc = this._now();
    this._write(() => {
      const session = this._requireActiveSession(sessionId);
      if (Number(session.current_entry_id) !== queueEntryId) {
        throw learningError('LEARNING_SESSION_NOT_ACTIVE', 'The queue entry is not current in this session', 409);
      }
      this.db.prepare(`UPDATE learning_queue_entries SET status = 'skipped', updated_at_utc = ? WHERE id = ?`)
        .run(nowUtc, queueEntryId);
      this._activateNext(Number(session.id), Number(session.queue_id), nowUtc);
    });
    return { session: this._sessionDto(this.db.prepare('SELECT * FROM learning_sessions WHERE id = ?').get(sessionId)) };
  }

  endSession(sessionId) {
    const nowUtc = this._now();
    this._write(() => {
      const session = this._requireActiveSession(sessionId);
      this.db.prepare(`
        UPDATE learning_queue_entries SET status = 'pending', updated_at_utc = ?
        WHERE queue_id = ? AND status IN ('active', 'skipped')
      `).run(nowUtc, session.queue_id);
      const remaining = Number(this.db.prepare(`
        SELECT COUNT(*) AS count FROM learning_queue_entries
        WHERE queue_id = ? AND status IN ('pending', 'deferred')
      `).get(session.queue_id).count);
      const sessionStatus = remaining === 0 ? 'completed' : 'ended';
      const queueStatus = remaining === 0 ? 'completed' : 'ready';
      this.db.prepare(`
        UPDATE learning_sessions
        SET status = ?, current_entry_id = NULL, revealed_entry_id = NULL,
            revealed_at_utc = NULL, last_activity_at_utc = ?, ended_at_utc = ?
        WHERE id = ?
      `).run(sessionStatus, nowUtc, nowUtc, session.id);
      this.db.prepare(`UPDATE learning_daily_queues SET status = ?, updated_at_utc = ? WHERE id = ?`)
        .run(queueStatus, nowUtc, session.queue_id);
    });
    return { session: this._sessionDto(this.db.prepare('SELECT * FROM learning_sessions WHERE id = ?').get(sessionId)) };
  }

  _requestHash(sessionId, input) {
    return sha256(stableJson({
      sessionId: Number(sessionId),
      queueEntryId: input.queueEntryId,
      studyItemId: input.studyItemId,
      rating: input.rating,
      expectedScheduleVersion: input.expectedScheduleVersion,
      responseMs: input.responseMs,
    }));
  }

  _validateReviewInput(sessionId, input = {}) {
    const id = integer(sessionId, 'sessionId', { min: 1 });
    const eventKey = String(input.eventKey || '').trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(eventKey)) {
      throw learningError('LEARNING_INVALID_REQUEST', 'eventKey must be a UUID', 400);
    }
    const normalized = {
      eventKey,
      queueEntryId: integer(input.queueEntryId, 'queueEntryId', { min: 1 }),
      studyItemId: integer(input.studyItemId, 'studyItemId', { min: 1 }),
      rating: integer(input.rating, 'rating', { min: 1, max: 4 }),
      expectedScheduleVersion: integer(input.expectedScheduleVersion, 'expectedScheduleVersion', { min: 0 }),
      responseMs: integer(input.responseMs, 'responseMs', { min: 0, max: 86_400_000 }),
    };
    return { sessionId: id, input: normalized, requestHash: this._requestHash(id, normalized) };
  }

  _eventDto(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      eventKey: row.event_key,
      studyItemId: Number(row.study_item_id),
      sessionId: Number(row.session_id),
      queueEntryId: Number(row.queue_entry_id),
      rating: Number(row.rating),
      responseMs: Number(row.response_ms),
      occurredAtUtc: row.occurred_at_utc,
      learningDay: row.learning_day,
      timeZone: row.time_zone,
      contentHash: row.content_hash,
      beforeState: parseJson(row.before_state_json, null),
      afterState: parseJson(row.after_state_json, null),
      algorithmId: row.algorithm_id,
      algorithmVersion: row.algorithm_version,
      parametersHash: row.parameters_hash,
      publicExplanation: parseJson(row.public_explanation_json, {}),
    };
  }

  getHistory(input = {}) {
    return getLearningHistory(this, input);
  }

  _reviewResponse(eventRow, { idempotent = false } = {}) {
    const scheduleRow = this.db.prepare(`
      SELECT *, version AS schedule_version, last_event_id AS schedule_last_event_id,
        algorithm_id AS schedule_algorithm_id, algorithm_version AS schedule_algorithm_version,
        parameters_hash AS schedule_parameters_hash, updated_at_utc AS schedule_updated_at_utc
      FROM learning_schedule_states WHERE study_item_id = ?
    `).get(eventRow.study_item_id);
    const event = this._eventDto(eventRow);
    const session = this.db.prepare('SELECT * FROM learning_sessions WHERE id = ?').get(eventRow.session_id);
    return {
      idempotent,
      reviewEvent: event,
      scheduleState: idempotent
        ? event.afterState
        : mapSchedule({ ...scheduleRow, study_item_id: eventRow.study_item_id }),
      publicExplanation: event.publicExplanation,
      queueProgress: this._queueProgress(Number(session.queue_id)),
      nextEntry: session.current_entry_id
        ? this._entryDto(this.db.prepare('SELECT * FROM learning_queue_entries WHERE id = ?').get(session.current_entry_id))
        : null,
      session: this._sessionDto(session),
    };
  }

  submitReview(sessionId, rawInput = {}) {
    const validated = this._validateReviewInput(sessionId, rawInput);
    let eventId;
    let idempotent = false;
    const nowUtc = this._now();

    this._write(() => {
      const existingEvent = this.db.prepare('SELECT * FROM learning_review_events WHERE event_key = ?').get(validated.input.eventKey);
      if (existingEvent) {
        if (existingEvent.request_hash !== validated.requestHash) {
          throw learningError(
            'LEARNING_IDEMPOTENCY_CONFLICT',
            'The event key was already used for a different review request',
            409
          );
        }
        eventId = Number(existingEvent.id);
        idempotent = true;
        return;
      }

      const session = this._requireActiveSession(validated.sessionId);
      const entry = this.db.prepare('SELECT * FROM learning_queue_entries WHERE id = ?').get(validated.input.queueEntryId);
      if (!entry || Number(entry.queue_id) !== Number(session.queue_id)
        || Number(entry.study_item_id) !== validated.input.studyItemId
        || Number(session.current_entry_id) !== Number(entry.id)) {
        throw learningError('LEARNING_SESSION_NOT_ACTIVE', 'The review entry is not current in this session', 409);
      }
      if (Number(session.revealed_entry_id) !== Number(entry.id)) {
        throw learningError('LEARNING_ANSWER_NOT_REVEALED', 'Reveal the answer before rating this item', 409);
      }
      const item = this.db.prepare('SELECT * FROM study_items WHERE id = ?').get(validated.input.studyItemId);
      if (!item) throw learningError('LEARNING_SOURCE_INELIGIBLE', 'The Study Item no longer exists', 409);
      if (item.lifecycle === 'archived') throw learningError('LEARNING_ITEM_ARCHIVED', 'The Study Item is archived', 409);
      if (item.lifecycle !== 'active' || !item.generation_id) {
        throw learningError('LEARNING_SOURCE_INELIGIBLE', 'The Study Item is not eligible for learning', 409);
      }
      const scheduleRow = this.db.prepare(`
        SELECT *, version AS schedule_version, last_event_id AS schedule_last_event_id,
          algorithm_id AS schedule_algorithm_id, algorithm_version AS schedule_algorithm_version,
          parameters_hash AS schedule_parameters_hash, updated_at_utc AS schedule_updated_at_utc
        FROM learning_schedule_states WHERE study_item_id = ?
      `).get(item.id);
      const before = mapSchedule(scheduleRow ? { ...scheduleRow, study_item_id: item.id } : null);
      const actualVersion = before ? before.version : 0;
      if (actualVersion !== validated.input.expectedScheduleVersion) {
        throw learningError(
          'LEARNING_SCHEDULE_CONFLICT',
          'The schedule changed; reload the current item before rating',
          409,
          { expectedVersion: validated.input.expectedScheduleVersion, actualVersion }
        );
      }
      const queue = this.db.prepare('SELECT * FROM learning_daily_queues WHERE id = ?').get(session.queue_id);
      const result = this.scheduler.schedule({
        state: schedulerState(before),
        rating: validated.input.rating,
        reviewedAtUtc: nowUtc,
      });
      const day = learningDay(nowUtc, queue.time_zone);
      const nextVersion = actualVersion + 1;
      const eventInsert = this.db.prepare(`
        INSERT INTO learning_review_events(
          event_key, request_hash, study_item_id, session_id, queue_entry_id,
          rating, response_ms, occurred_at_utc, learning_day, time_zone, content_hash,
          before_state_json, after_state_json, algorithm_id, algorithm_version,
          parameters_hash, public_explanation_json, created_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        validated.input.eventKey,
        validated.requestHash,
        item.id,
        session.id,
        entry.id,
        validated.input.rating,
        validated.input.responseMs,
        nowUtc,
        day,
        queue.time_zone,
        item.content_hash,
        stableJson(before),
        stableJson({ ...result.afterState, version: nextVersion }),
        result.algorithm.algorithmId,
        result.algorithm.algorithmVersion,
        result.algorithm.parametersHash,
        stableJson(result.publicExplanation),
        nowUtc
      );
      eventId = Number(eventInsert.lastInsertRowid);
      const after = result.afterState;
      if (before) {
        const updated = this.db.prepare(`
          UPDATE learning_schedule_states SET
            fsrs_state = ?, due_at_utc = ?, last_reviewed_at_utc = ?, stability = ?, difficulty = ?,
            elapsed_days = ?, scheduled_days = ?, reps = ?, lapses = ?, step = ?, version = ?,
            last_event_id = ?, algorithm_id = ?, algorithm_version = ?, parameters_hash = ?, updated_at_utc = ?
          WHERE study_item_id = ? AND version = ?
        `).run(
          after.fsrsState, after.dueAtUtc, after.lastReviewedAtUtc, after.stability, after.difficulty,
          after.elapsedDays, after.scheduledDays, after.reps, after.lapses, after.step, nextVersion,
          eventId, result.algorithm.algorithmId, result.algorithm.algorithmVersion,
          result.algorithm.parametersHash, nowUtc, item.id, actualVersion
        );
        if (updated.changes !== 1) {
          throw learningError('LEARNING_SCHEDULE_CONFLICT', 'The schedule changed during review submission', 409);
        }
      } else {
        this.db.prepare(`
          INSERT INTO learning_schedule_states(
            study_item_id, fsrs_state, due_at_utc, last_reviewed_at_utc, stability, difficulty,
            elapsed_days, scheduled_days, reps, lapses, step, version, last_event_id,
            algorithm_id, algorithm_version, parameters_hash, updated_at_utc
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
        `).run(
          item.id, after.fsrsState, after.dueAtUtc, after.lastReviewedAtUtc, after.stability, after.difficulty,
          after.elapsedDays, after.scheduledDays, after.reps, after.lapses, after.step,
          eventId, result.algorithm.algorithmId, result.algorithm.algorithmVersion,
          result.algorithm.parametersHash, nowUtc
        );
      }
      const shortTerm = Boolean(result.publicExplanation.shortTerm);
      this.db.prepare(`
        UPDATE learning_queue_entries SET
          reason = ?, bucket = ?, provider_score = ?, explanation_json = ?,
          available_at_utc = ?, due_at_utc = ?, status = ?,
          attempts = attempts + 1, last_event_id = ?, updated_at_utc = ?
        WHERE id = ?
      `).run(
        shortTerm ? 'difficult-reappearance' : entry.reason,
        shortTerm ? 5 : entry.bucket,
        shortTerm ? null : entry.provider_score,
        shortTerm ? stableJson({
          code: 'difficult-reappearance',
          label: '本日再次练习',
          provider: { id: 'base-policy', version: '1', score: null },
        }) : entry.explanation_json,
        shortTerm ? after.dueAtUtc : null,
        after.dueAtUtc,
        shortTerm ? 'deferred' : 'completed',
        eventId,
        nowUtc,
        entry.id
      );
      this.db.prepare(`
        UPDATE learning_manual_queue_intents
        SET status = 'completed', completion_review_event_id = ?, completed_at_utc = ?, updated_at_utc = ?
        WHERE queue_entry_id = ? AND study_item_id = ? AND status = 'active'
      `).run(eventId, nowUtc, nowUtc, entry.id, item.id);
      this._activateNext(Number(session.id), Number(session.queue_id), nowUtc);
      const remaining = Number(this.db.prepare(`
        SELECT COUNT(*) AS count FROM learning_queue_entries
        WHERE queue_id = ? AND status IN ('pending', 'deferred', 'active', 'skipped')
      `).get(session.queue_id).count);
      if (remaining === 0) {
        this.db.prepare(`
          UPDATE learning_sessions SET status = 'completed', current_entry_id = NULL,
            revealed_entry_id = NULL, revealed_at_utc = NULL, last_activity_at_utc = ?, ended_at_utc = ?
          WHERE id = ?
        `).run(nowUtc, nowUtc, session.id);
        this.db.prepare(`UPDATE learning_daily_queues SET status = 'completed', updated_at_utc = ? WHERE id = ?`)
          .run(nowUtc, session.queue_id);
      }
    });

    const event = this.db.prepare('SELECT * FROM learning_review_events WHERE id = ?').get(eventId);
    return this._reviewResponse(event, { idempotent });
  }

  getReviewByKey(eventKey) {
    const key = String(eventKey || '').trim();
    const event = this.db.prepare('SELECT * FROM learning_review_events WHERE event_key = ?').get(key);
    if (!event) throw learningError('LEARNING_REVIEW_NOT_FOUND', 'No review exists for this event key', 404);
    return this._reviewResponse(event, { idempotent: true });
  }

  async getItem(itemId) {
    return getStudyItemView(this, itemId);
  }
}

module.exports = {
  DEFAULT_ACTION_GOAL,
  DEFAULT_NEW_LIMIT,
  LearningService,
  buildQueueCandidates,
  mapSchedule,
};
