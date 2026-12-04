'use strict';

const sourceStats = new WeakMap();

function mapEntry(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    language: row.language,
    surfaceForm: row.surface_form,
    normalizedForm: row.normalized_form,
    lemma: row.lemma,
    reading: row.reading,
    partOfSpeech: row.part_of_speech,
    zhGloss: row.zh_gloss,
    senseKey: row.sense_key,
    sourceId: row.source_id,
    dictionaryVersion: row.dictionary_version,
    sourceRef: row.source_ref_json ? JSON.parse(row.source_ref_json) : {},
    status: row.status,
  };
}

function findEntries(db, language, normalizedForms = [], options = {}) {
  const forms = [...new Set(normalizedForms.map((value) => String(value || '').trim()).filter(Boolean))];
  if (!forms.length) return [];
  const placeholders = forms.map(() => '?').join(', ');
  const limit = Math.max(1, Math.min(Number(options.limit) || 40, 100));
  const rows = db.prepare(`
    SELECT * FROM local_dictionary_entries
    WHERE language = ? AND status = 'active' AND normalized_form IN (${placeholders})
    ORDER BY CASE normalized_form ${forms.map(() => 'WHEN ? THEN ?').join(' ')} ELSE 999 END, id ASC
    LIMIT ?
  `).all(
    language,
    ...forms,
    ...forms.flatMap((form, index) => [form, index]),
    limit,
  );
  return rows.map(mapEntry);
}

function findEntry(db, language, normalizedForms = []) {
  return findEntries(db, language, normalizedForms, { limit: 1 })[0] || null;
}

function findEntryByIdentity(db, payload) {
  const row = db.prepare(`
    SELECT * FROM local_dictionary_entries
    WHERE language = @language
      AND normalized_form = @normalizedForm
      AND sense_key = @senseKey
      AND dictionary_version = @dictionaryVersion
    LIMIT 1
  `).get(payload);
  return mapEntry(row);
}

function retirePreviousVersions(db, { sourceId, dictionaryVersion, updatedAtUtc }) {
  sourceStats.delete(db);
  return db.prepare(`
    UPDATE local_dictionary_entries
    SET status = 'retired', updated_at_utc = @updatedAtUtc
    WHERE source_id = @sourceId
      AND dictionary_version <> @dictionaryVersion
      AND status = 'active'
  `).run({ sourceId, dictionaryVersion, updatedAtUtc }).changes;
}

function upsertEntry(db, payload) {
  sourceStats.delete(db);
  db.prepare(`
    INSERT INTO local_dictionary_entries(
      language, surface_form, normalized_form, lemma, reading, part_of_speech,
      zh_gloss, sense_key, source_id, dictionary_version, source_ref_json,
      status, created_at_utc, updated_at_utc
    ) VALUES (
      @language, @surfaceForm, @normalizedForm, @lemma, @reading, @partOfSpeech,
      @zhGloss, @senseKey, @sourceId, @dictionaryVersion, @sourceRefJson,
      'active', @createdAtUtc, @createdAtUtc
    )
    ON CONFLICT(language, normalized_form, sense_key, dictionary_version)
    DO UPDATE SET
      surface_form = excluded.surface_form,
      lemma = excluded.lemma,
      reading = excluded.reading,
      part_of_speech = excluded.part_of_speech,
      zh_gloss = excluded.zh_gloss,
      source_id = excluded.source_id,
      source_ref_json = excluded.source_ref_json,
      status = 'active',
      updated_at_utc = excluded.updated_at_utc
  `).run(payload);
  return findEntryByIdentity(db, payload);
}

function countEntries(db, dictionaryVersion) {
  return Number(db.prepare(
    'SELECT COUNT(*) AS count FROM local_dictionary_entries WHERE dictionary_version = ?'
  ).get(dictionaryVersion).count);
}

function listSourceStats(db) {
  // CLI imports use a different connection. Never publish uncommitted statistics.
  const version = db.pragma('data_version', { simple: true });
  const cached = sourceStats.get(db);
  if (!db.inTransaction && cached?.version === version) return cached.rows.map(row => ({ ...row }));
  const rows = db.prepare(`
    SELECT source_id AS sourceId,
      dictionary_version AS dictionaryVersion,
      language,
      status,
      COUNT(*) AS entryCount,
      MAX(updated_at_utc) AS updatedAtUtc
    FROM local_dictionary_entries
    GROUP BY source_id, dictionary_version, language, status
    ORDER BY status = 'active' DESC, source_id, dictionary_version DESC, language
  `).all().map((row) => ({ ...row, entryCount: Number(row.entryCount) }));
  if (!db.inTransaction) sourceStats.set(db, { version, rows });
  return rows.map(row => ({ ...row }));
}

// Loads the curated starter catalog once per catalog version and retires
// the rows of earlier versions; an already seeded version is left untouched.
function seedCatalog(db, catalog) {
  if (countEntries(db, catalog.version) > 0) return;
  const now = new Date().toISOString();
  const insert = db.transaction(() => {
    catalog.entries.forEach((entry) => upsertEntry(db, {
      language: entry.language,
      surfaceForm: entry.surfaceForm,
      normalizedForm: entry.normalizedForm,
      lemma: entry.lemma || entry.surfaceForm,
      reading: entry.reading || null,
      partOfSpeech: entry.partOfSpeech || null,
      zhGloss: entry.zhGloss,
      senseKey: entry.senseKey || 'default',
      sourceId: catalog.sourceId,
      dictionaryVersion: catalog.version,
      sourceRefJson: JSON.stringify({
        ...(entry.sourceRef || {}),
        license: catalog.license,
        catalog: catalog.version,
      }),
      createdAtUtc: now,
    }));
    retirePreviousVersions(db, {
      sourceId: catalog.sourceId,
      dictionaryVersion: catalog.version,
      updatedAtUtc: now,
    });
  });
  insert();
}

module.exports = {
  findEntry,
  findEntries,
  findEntryByIdentity,
  countEntries,
  mapEntry,
  listSourceStats,
  retirePreviousVersions,
  seedCatalog,
  upsertEntry,
};
