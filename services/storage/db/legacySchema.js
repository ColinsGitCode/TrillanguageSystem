'use strict';

const log = require('../../../lib/logger').child({ module: 'svc/database' });
const { ensureGenerationsFtsInfrastructure } = require('./ftsInfrastructure');

// Compatibility for databases created before database/schema.sql and the versioned
// migration runner owned every definition. Fresh databases get everything from
// schema.sql; these steps only converge older files on startup.

function readTableColumns(db, tableName) {
  return db.prepare(`PRAGMA table_info(${tableName})`).all();
}

function ensureTableColumns(db, tableName, columnDefs = []) {
  if (!Array.isArray(columnDefs) || columnDefs.length === 0) return;
  const existing = new Set(
    readTableColumns(db, tableName).map((col) => String(col.name || '').toLowerCase())
  );
  columnDefs.forEach((columnDef) => {
    const parts = String(columnDef || '').trim().split(/\s+/);
    const columnName = String(parts[0] || '').trim();
    if (!columnName) return;
    if (existing.has(columnName.toLowerCase())) return;
    try {
      db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnDef}`);
      existing.add(columnName.toLowerCase());
    } catch (err) {
      log.warn({ err, table: tableName, column: columnName }, 'column migration skipped');
    }
  });
}

// One-shot cleanup of retired product domains. These tables are no longer
// created by schema.sql. Child tables are listed before parents and foreign
// keys are disabled for the transaction so legacy databases can converge to
// the current Cards Factory schema on startup.
const DEPRECATED_TABLES = Object.freeze([
  'knowledge_grammar_refs',
  'knowledge_cluster_cards',
  'knowledge_synonym_members',
  'knowledge_synonym_candidates',
  'knowledge_synonym_jobs_meta',
  'knowledge_outputs_raw',
  'knowledge_terms_index',
  'knowledge_issues',
  'knowledge_grammar_patterns',
  'knowledge_clusters',
  'knowledge_synonym_groups',
  'knowledge_jobs',
  'card_reviews',
  'card_srs',
  'user_preferences',
  'few_shot_examples',
  'few_shot_runs',
  'experiment_rounds',
  'teacher_references',
  'experiment_samples',
  'example_unit_sources',
  'example_reviews',
  'review_campaign_items',
  'review_campaigns',
  'example_units',
  'card_training_assets',
]);

function dropDeprecatedTables(db) {
  try {
    db.pragma('foreign_keys = OFF');
    const tx = db.transaction(() => {
      DEPRECATED_TABLES.forEach((table) => {
        db.exec(`DROP TABLE IF EXISTS ${table};`);
      });
    });
    tx();
  } catch (err) {
    log.warn({ err }, 'dropping deprecated tables failed');
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

function ensureLegacyColumns(db) {
  const columns = db.prepare(`PRAGMA table_info(generations)`).all();
  const columnSet = new Set(columns.map((col) => String(col.name || '').toLowerCase()));
  const migrations = [];

  if (!columnSet.has('card_type')) {
    migrations.push(`ALTER TABLE generations ADD COLUMN card_type TEXT NOT NULL DEFAULT 'trilingual'`);
  }
  if (!columnSet.has('source_mode')) {
    migrations.push(`ALTER TABLE generations ADD COLUMN source_mode TEXT`);
  }
  if (!columnSet.has('content_hash')) {
    migrations.push(`ALTER TABLE generations ADD COLUMN content_hash TEXT`);
  }

  migrations.forEach((sql) => {
    try {
      db.exec(sql);
    } catch (err) {
      log.warn({ err, sql }, 'migration skipped');
    }
  });

  ensureGenerationsFtsInfrastructure(db);

  // database/schema.sql creates every table, index and trigger and runs first; this
  // method only adds columns that databases older than those definitions still lack.
  ensureTableColumns(db, 'generation_jobs', [
    "job_type TEXT NOT NULL DEFAULT 'trilingual'",
    'phrase_raw TEXT',
    'source_mode TEXT',
    'target_folder TEXT',
    "llm_provider TEXT NOT NULL DEFAULT 'deepseek'",
    'llm_model TEXT',
    'enable_compare INTEGER DEFAULT 0',
    'max_retries INTEGER NOT NULL DEFAULT 2',
    'source_context_json TEXT',
    'retry_after_ts INTEGER',
    'created_by_client TEXT',
    'result_generation_id INTEGER',
    'result_folder TEXT',
    'result_base_filename TEXT',
    'request_payload_json TEXT',
    'result_summary_json TEXT',
    'cleared_at DATETIME'
  ]);
}

module.exports = {
  DEPRECATED_TABLES,
  dropDeprecatedTables,
  ensureLegacyColumns,
  ensureTableColumns,
  readTableColumns,
};
