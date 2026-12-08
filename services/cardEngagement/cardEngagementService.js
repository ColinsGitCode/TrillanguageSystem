'use strict';

const crypto = require('node:crypto');
const dbService = require('../storage/databaseService');
const cardEngagement = require('../storage/db/cardEngagement');
const { bindRepository } = require('../storage/repositoryBinding');
const { normalizeTagValue } = require('../dataPreparation/rules');
const { DEFAULT_TIME_ZONE, learningDay } = require('../learning/time/learningTime');

const EVENT_KINDS = new Set([
  'generation_requested',
  'duplicate_card_hit',
  'existing_card_opened',
  'added_to_today',
  'new_version_requested',
  'library_search_submitted',
]);
const CARD_TYPES = new Set(['trilingual', 'grammar_ja', 'scenario_phrase', 'textbook_track']);
const SOURCE_SURFACES = new Set(['cards_factory', 'card_modal', 'learning_history', 'api']);
const EVENT_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/u;
// The small facts callers attach to an event. Anything else (free text, nested objects, large
// values) is dropped, so an event row stays small and never holds what the reader was reading.
const METADATA_FIELDS = Object.freeze({
  readOnly: 'flag',
  preflight: 'flag',
  activeJob: 'flag',
  resultCount: 'count',
  duplicateCount: 'count',
  existingVersionCount: 'count',
  queuedStudyItems: 'count',
  eligibleStudyItems: 'count',
  totalStudyItems: 'count',
  scope: 'label',
  folder: 'label',
  sourceMode: 'label',
  duplicatePolicy: 'label',
});
const METADATA_LABEL_MAX_CHARS = 80;

function allowedMetadata(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const metadata = {};
  for (const [key, kind] of Object.entries(METADATA_FIELDS)) {
    const value = input[key];
    if (kind === 'flag' && typeof value === 'boolean') metadata[key] = value;
    if (kind === 'count' && Number.isSafeInteger(value) && value >= 0) metadata[key] = value;
    if (kind === 'label' && typeof value === 'string' && value.length > 0
      && [...value].length <= METADATA_LABEL_MAX_CHARS) metadata[key] = value;
  }
  return metadata;
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
}

function requestHash(value) {
  return crypto.createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
}

function interactionError(code, message, status = 400, details) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  error.details = details;
  return error;
}

function createCardEngagementStore({ dbService: database }) {
  return bindRepository(database, {
    reads: {
      aggregateForCard: cardEngagement.aggregateForCard,
      aggregateRange: cardEngagement.aggregateRange,
      getByKey: cardEngagement.getByKey,
      learningTimeZone: cardEngagement.learningTimeZone,
      listTodayCards: cardEngagement.listTodayCards,
    },
    writes: { insert: cardEngagement.insert },
  });
}

class CardEngagementService {
  // `cards` is the core card store (generation reads); `store` owns the engagement events.
  constructor({
    cards = dbService,
    store = createCardEngagementStore({ dbService }),
    now = () => new Date().toISOString(),
  } = {}) {
    this.cards = cards;
    this.store = store;
    this.now = now;
  }

  timeZone() {
    return this.store.learningTimeZone() || DEFAULT_TIME_ZONE;
  }

  record(input = {}) {
    const eventKey = String(input.eventKey || '').trim();
    if (!EVENT_KEY_PATTERN.test(eventKey)) {
      throw interactionError('CARD_ENGAGEMENT_INVALID_REQUEST', 'eventKey must be 8-128 safe characters');
    }
    const eventKind = String(input.eventKind || '').trim();
    if (!EVENT_KINDS.has(eventKind)) {
      throw interactionError('CARD_ENGAGEMENT_INVALID_REQUEST', 'eventKind is not supported');
    }
    const cardType = String(input.cardType || 'trilingual').trim();
    if (!CARD_TYPES.has(cardType)) {
      throw interactionError('CARD_ENGAGEMENT_INVALID_REQUEST', 'cardType is not supported');
    }
    const sourceSurface = String(input.sourceSurface || 'cards_factory').trim();
    if (!SOURCE_SURFACES.has(sourceSurface)) {
      throw interactionError('CARD_ENGAGEMENT_INVALID_REQUEST', 'sourceSurface is not supported');
    }
    const generationId = input.generationId ? Number(input.generationId) : null;
    const generation = generationId ? this.cards.getGenerationById(generationId) : null;
    if (generationId && !generation) {
      throw interactionError('CARD_ENGAGEMENT_GENERATION_NOT_FOUND', 'Generation not found', 404);
    }
    const phraseNormalized = normalizeTagValue(input.phrase || generation?.phrase || '');
    if (!phraseNormalized || [...phraseNormalized].length > 500) {
      throw interactionError('CARD_ENGAGEMENT_INVALID_REQUEST', 'phrase must contain 1-500 characters');
    }
    const timeZone = this.timeZone();
    const createdAtUtc = this.now();
    const payload = {
      generationId,
      phraseNormalized,
      cardType,
      eventKind,
      sourceSurface,
      metadata: allowedMetadata(input.metadata),
    };
    const hash = requestHash(payload);
    const existing = this.store.getByKey(eventKey);
    if (existing) {
      if (existing.request_hash !== hash) {
        throw interactionError('CARD_ENGAGEMENT_IDEMPOTENCY_CONFLICT', 'eventKey was used for another interaction', 409);
      }
      return { idempotent: true, event: cardEngagement.mapEvent(existing) };
    }
    return {
      idempotent: false,
      event: this.store.insert({
        ...payload,
        eventKey,
        requestHash: hash,
        learningDay: learningDay(createdAtUtc, timeZone),
        timeZone,
        createdAtUtc,
      }),
    };
  }

  stats(generationId) {
    const generation = this.cards.getGenerationById(Number(generationId));
    if (!generation) throw interactionError('CARD_ENGAGEMENT_GENERATION_NOT_FOUND', 'Generation not found', 404);
    const phraseNormalized = normalizeTagValue(generation.phrase);
    const aggregate = this.store.aggregateForCard({
      id: Number(generation.id),
      phraseNormalized,
      cardType: generation.card_type || 'trilingual',
    });
    const versions = this.cards.findDuplicateGenerations(generation.phrase, generation.card_type || 'trilingual');
    const counts = aggregate.byKind;
    const attentionScore = Math.min(30,
      Math.min(12, Number(counts.duplicate_card_hit || 0) * 3)
      + Math.min(6, Number(counts.existing_card_opened || 0))
      + Math.min(8, Number(counts.added_to_today || 0) * 4)
      + Math.min(4, Number(counts.generation_requested || 0))
    );
    return {
      generationId: Number(generation.id),
      phrase: generation.phrase,
      cardType: generation.card_type || 'trilingual',
      generationRequests: Number(counts.generation_requested || 0),
      duplicateHits: Number(counts.duplicate_card_hit || 0),
      opens: Number(counts.existing_card_opened || 0),
      addedToToday: Number(counts.added_to_today || 0),
      newVersionRequests: Number(counts.new_version_requested || 0),
      successfulVersions: versions.length,
      reviewCount: aggregate.reviewCount,
      attentionScore,
      lastInteractionAtUtc: aggregate.lastInteractionAtUtc,
      lastInteractionDay: aggregate.lastInteractionDay,
    };
  }

  today() {
    const timeZone = this.timeZone();
    const day = learningDay(this.now(), timeZone);
    return { learningDay: day, timeZone, cards: this.store.listTodayCards(day) };
  }

  range(startDay, endDay) {
    return this.store.aggregateRange(startDay, endDay);
  }
}

module.exports = new CardEngagementService();
module.exports.CardEngagementService = CardEngagementService;
module.exports.createCardEngagementStore = createCardEngagementStore;
