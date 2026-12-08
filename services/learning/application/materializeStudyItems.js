'use strict';

const crypto = require('node:crypto');
const { LEARNING_P0_TABLES, assertLearningP0Postconditions } = require('../../storage/db/migrationRunner');
const materializationRows = require('../../storage/db/learningMaterialization');
const {
  LEGACY_SCENARIO_EXPRESSION_COUNT,
  getScenarioExpressionCount,
  isSupportedScenarioExpressionCount,
} = require('../../../lib/scenarioCardContract');

const EXTRACTOR_VERSION = 'learning-unit-v1';
const ADMISSION_STATE_VERSION = 'learning-admission-v1';

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function twoDigits(value) {
  return String(value).padStart(2, '0');
}

function expandStudyUnits(card) {
  if (card.recommendation.status === 'whole-card-only') {
    return [{
      unitKey: 'whole',
      unitKind: 'whole_card',
      locator: { schemaVersion: 1, extractorVersion: EXTRACTOR_VERSION, section: 'whole-card' },
    }];
  }
  if (card.recommendation.status !== 'eligible') return [];
  if (card.cardType === 'trilingual') {
    return ['en', 'ja'].map((language) => ({
      unitKey: language,
      unitKind: `trilingual_${language}`,
      locator: { schemaVersion: 1, extractorVersion: EXTRACTOR_VERSION, section: 'trilingual', language },
    }));
  }
  if (card.cardType === 'grammar_ja') {
    return [{
      unitKey: 'grammar',
      unitKind: 'grammar_ja',
      locator: { schemaVersion: 1, extractorVersion: EXTRACTOR_VERSION, section: 'grammar' },
    }];
  }
  if (card.cardType === 'scenario_phrase') {
    const expressionCount = Number(
      card.scenarioExpressionCount
      ?? card.structure?.scenarioExpressionCount
      ?? LEGACY_SCENARIO_EXPRESSION_COUNT
    );
    if (!isSupportedScenarioExpressionCount(expressionCount)) {
      throw new Error(`Unsupported scenario expression count: ${expressionCount}`);
    }
    return Array.from({ length: expressionCount }, (_, index) => {
      const ordinal = index + 1;
      const sourceHeading = twoDigits(ordinal);
      return {
        unitKey: `scenario:${sourceHeading}`,
        unitKind: 'scenario_bilingual',
        locator: {
          schemaVersion: 1,
          extractorVersion: EXTRACTOR_VERSION,
          section: 'scenario-expression',
          ordinal,
          sourceHeading,
        },
      };
    });
  }
  throw new Error(`Unsupported eligible card type: ${card.cardType}`);
}

// Study units for a card admitted online. The generation flow computes them
// and hands them to the generation insert, which stores them in the same
// transaction without knowing how a card expands into units.
function buildOnlineStudyUnits({ cardType, admissionStatus, markdown }) {
  return expandStudyUnits({
    cardType,
    recommendation: { status: admissionStatus },
    scenarioExpressionCount: cardType === 'scenario_phrase'
      ? getScenarioExpressionCount(markdown)
      : undefined,
  }).map((unit) => ({
    unitKey: unit.unitKey,
    unitKind: unit.unitKind,
    locatorJson: stableJson(unit.locator),
  }));
}

function validateEligibilityReport(report) {
  if (!report?.run?.stateHash || !Array.isArray(report.cards)) {
    throw new TypeError('Eligibility report must include run.stateHash and cards');
  }
  if (report.summary?.statusCounts?.unresolved !== 0) {
    throw new Error('Eligibility report contains unresolved cards');
  }
  const ids = new Set();
  for (const card of report.cards) {
    if (!Number.isInteger(Number(card.generationId)) || Number(card.generationId) <= 0) {
      throw new TypeError('Eligibility report contains an invalid generationId');
    }
    if (ids.has(Number(card.generationId))) throw new Error(`Duplicate generation in report: ${card.generationId}`);
    ids.add(Number(card.generationId));
    if (!/^[a-f0-9]{64}$/u.test(card.contentHash || '')) {
      throw new Error(`Invalid content hash for generation ${card.generationId}`);
    }
    if (!['eligible', 'whole-card-only', 'quarantined', 'unresolved'].includes(card.recommendation?.status)) {
      throw new Error(`Invalid recommendation for generation ${card.generationId}`);
    }
  }
}

function buildMaterializationPlan(report) {
  validateEligibilityReport(report);
  const admissions = [];
  const items = [];
  for (const card of report.cards) {
    const generationId = Number(card.generationId);
    const materializable = ['eligible', 'whole-card-only'].includes(card.recommendation.status);
    admissions.push({
      generationId,
      status: card.recommendation.status,
      contentHash: card.contentHash,
      reasons: card.recommendation.reasons || [],
      decisionVersion: String(report.run.decisionsVersion || 'unknown'),
      stateVersion: ADMISSION_STATE_VERSION,
      dpStateHash: report.run.stateHash,
      disposition: materializable ? 'create-items' : 'exclude',
      identityAnchorGenerationId: generationId,
    });
    for (const unit of expandStudyUnits(card)) {
      items.push({
        generationId,
        sourceGenerationId: generationId,
        unitKey: unit.unitKey,
        unitKind: unit.unitKind,
        locatorJson: stableJson(unit.locator),
        contentHash: card.contentHash,
      });
    }
  }
  const byKind = {};
  for (const item of items) byKind[item.unitKind] = (byKind[item.unitKind] || 0) + 1;
  const identityDigest = sha256(stableJson(items.map((item) => ({
    sourceGenerationId: item.sourceGenerationId,
    unitKey: item.unitKey,
    unitKind: item.unitKind,
    locatorJson: item.locatorJson,
  }))));
  return { admissions, items, byKind, identityDigest };
}

function compareAdmission(existing, expected) {
  if (!existing) return 'insert';
  const same = existing.status === expected.status
    && existing.content_hash === expected.contentHash
    && existing.reasons_json === stableJson(expected.reasons)
    && existing.decision_version === expected.decisionVersion
    && existing.state_version === expected.stateVersion
    && existing.dp_state_hash === expected.dpStateHash
    && existing.materialization_disposition === expected.disposition
    && Number(existing.identity_anchor_generation_id) === expected.identityAnchorGenerationId
    && existing.admission_source === 'dp7';
  return same ? 'unchanged' : 'update';
}

function compareItem(existing, expected) {
  if (!existing) return 'insert';
  const same = Number(existing.generation_id) === expected.generationId
    && existing.unit_kind === expected.unitKind
    && existing.unit_locator_json === expected.locatorJson
    && existing.content_hash === expected.contentHash
    && existing.lifecycle === 'active';
  return same ? 'unchanged' : 'update';
}

function materializeLearningP0(db, { report, apply = false, now = () => new Date().toISOString() }) {
  assertLearningP0Postconditions(db);
  const plan = buildMaterializationPlan(report);
  const generations = new Map(materializationRows.listMaterializableGenerations(db)
    .map((row) => [Number(row.id), row]));
  if (generations.size !== report.cards.length) {
    throw new Error(`Eligibility report card count ${report.cards.length} does not match database ${generations.size}`);
  }
  for (const card of report.cards) {
    const generation = generations.get(Number(card.generationId));
    if (!generation) throw new Error(`Generation ${card.generationId} is missing`);
    if (generation.content_hash !== card.contentHash) {
      throw new Error(`Generation ${card.generationId} content hash changed after eligibility report`);
    }
    if (generation.card_type !== card.cardType) {
      throw new Error(`Generation ${card.generationId} card type changed after eligibility report`);
    }
  }

  const existingAdmissions = new Map(materializationRows.listAdmissions(db)
    .map((row) => [Number(row.generation_id), row]));
  const existingItems = new Map(materializationRows.listCardStudyItems(db)
    .map((row) => [`${row.source_generation_id}:${row.unit_key}`, row]));
  const admissionActions = { insert: 0, update: 0, unchanged: 0 };
  const itemActions = { insert: 0, update: 0, unchanged: 0, suspend: 0 };
  for (const admission of plan.admissions) {
    admissionActions[compareAdmission(existingAdmissions.get(admission.generationId), admission)] += 1;
  }
  const expectedItemKeys = new Set();
  for (const item of plan.items) {
    const key = `${item.sourceGenerationId}:${item.unitKey}`;
    expectedItemKeys.add(key);
    itemActions[compareItem(existingItems.get(key), item)] += 1;
  }
  for (const [key, item] of existingItems) {
    if (!expectedItemKeys.has(key) && item.lifecycle === 'active') itemActions.suspend += 1;
  }

  if (apply) {
    const timestamp = now();
    const admissions = [];
    for (const admission of plan.admissions) {
      const action = compareAdmission(existingAdmissions.get(admission.generationId), admission);
      if (action === 'unchanged') continue;
      admissions.push({ action, payload: { ...admission, reasonsJson: stableJson(admission.reasons), timestamp } });
    }
    const items = [];
    for (const item of plan.items) {
      const key = `${item.sourceGenerationId}:${item.unitKey}`;
      const action = compareItem(existingItems.get(key), item);
      if (action === 'unchanged') continue;
      items.push({ action, payload: { ...item, timestamp } });
    }
    const suspendItemIds = [];
    for (const [key, item] of existingItems) {
      if (!expectedItemKeys.has(key) && item.lifecycle === 'active') suspendItemIds.push(item.id);
    }
    materializationRows.applyMaterialization(db, { admissions, items, suspendItemIds, timestamp });
  }

  return {
    apply,
    dpStateHash: report.run.stateHash,
    expectedAdmissions: plan.admissions.length,
    expectedStudyItems: plan.items.length,
    byKind: plan.byKind,
    identityDigest: plan.identityDigest,
    admissionActions,
    itemActions,
    learningTables: LEARNING_P0_TABLES,
  };
}

module.exports = {
  ADMISSION_STATE_VERSION,
  EXTRACTOR_VERSION,
  buildMaterializationPlan,
  buildOnlineStudyUnits,
  expandStudyUnits,
  materializeLearningP0,
  stableJson,
  validateEligibilityReport,
};
