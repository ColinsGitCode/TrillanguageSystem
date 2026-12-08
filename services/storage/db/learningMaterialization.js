'use strict';

// SQL for the one-time Learning P0 materializer (scripts/maintenance/materializeLearningP0.js):
// the cards it covers, the admissions and Study Items that already exist, and one transaction
// that writes the planned changes in the order given. Planning and comparison stay in
// services/learning/application/materializeStudyItems.js.

function listMaterializableGenerations(db) {
  return db.prepare(
    "SELECT id, card_type, content_hash FROM generations WHERE card_type <> 'textbook_track' ORDER BY id"
  ).all();
}

function listAdmissions(db) {
  return db.prepare(
    'SELECT * FROM learning_source_admissions'
  ).all();
}

function listCardStudyItems(db) {
  return db.prepare(
    `
      SELECT item.*
      FROM study_items item
      JOIN generations generation ON generation.id = item.source_generation_id
      WHERE generation.card_type <> 'textbook_track'
    `
  ).all();
}

// admissions and items are [{ action: 'insert' | 'update', payload }] in plan order; payloads
// carry the named parameters below. suspendItemIds are Study Items that left the plan.
function applyMaterialization(db, { admissions, items, suspendItemIds, timestamp }) {
  const insertAdmission = db.prepare(`
    INSERT INTO learning_source_admissions(
      generation_id, status, content_hash, reasons_json, decision_version, state_version,
      dp_state_hash, materialization_disposition, identity_anchor_generation_id,
      admission_source, evaluated_at_utc, created_at_utc, updated_at_utc
    ) VALUES (
      @generationId, @status, @contentHash, @reasonsJson, @decisionVersion, @stateVersion,
      @dpStateHash, @disposition, @identityAnchorGenerationId,
      'dp7', @timestamp, @timestamp, @timestamp
    )
  `);
  const updateAdmission = db.prepare(`
    UPDATE learning_source_admissions SET
      status=@status, content_hash=@contentHash, reasons_json=@reasonsJson,
      decision_version=@decisionVersion, state_version=@stateVersion, dp_state_hash=@dpStateHash,
      materialization_disposition=@disposition,
      identity_anchor_generation_id=@identityAnchorGenerationId,
      admission_source='dp7', evaluated_at_utc=@timestamp, updated_at_utc=@timestamp
    WHERE generation_id=@generationId
  `);
  const insertItem = db.prepare(`
    INSERT INTO study_items(
      generation_id, source_generation_id, unit_key, unit_kind, unit_locator_json,
      content_hash, content_revision, lifecycle, created_at_utc, updated_at_utc
    ) VALUES (
      @generationId, @sourceGenerationId, @unitKey, @unitKind, @locatorJson,
      @contentHash, 1, 'active', @timestamp, @timestamp
    )
  `);
  const updateItem = db.prepare(`
    UPDATE study_items SET
      generation_id=@generationId, unit_kind=@unitKind, unit_locator_json=@locatorJson,
      content_revision=content_revision + CASE
        WHEN content_hash <> @contentHash OR unit_locator_json <> @locatorJson OR unit_kind <> @unitKind THEN 1
        ELSE 0 END,
      content_hash=@contentHash, lifecycle='active', lifecycle_reason=NULL, updated_at_utc=@timestamp
    WHERE source_generation_id=@sourceGenerationId AND unit_key=@unitKey
  `);
  const suspendItem = db.prepare(`
    UPDATE study_items SET lifecycle='suspended', lifecycle_reason='source-ineligible', updated_at_utc=?
    WHERE id=?
  `);
  const transaction = db.transaction(() => {
    for (const { action, payload } of admissions) {
      if (action === 'insert') insertAdmission.run(payload);
      else updateAdmission.run(payload);
    }
    for (const { action, payload } of items) {
      if (action === 'insert') insertItem.run(payload);
      else updateItem.run(payload);
    }
    for (const id of suspendItemIds) suspendItem.run(timestamp, id);
  });
  transaction();
}

module.exports = {
  applyMaterialization,
  listAdmissions,
  listCardStudyItems,
  listMaterializableGenerations,
};
