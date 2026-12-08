'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const rows = require('../../services/storage/db/languageMetadata');
const {
  createLanguageMetadataProposalReviewService,
} = require('../../services/languageMetadata/application/proposalReviewService');

const SCHEMA = fs.readFileSync(path.join(__dirname, '../../database/schema.sql'), 'utf8');
const HASH = 'a'.repeat(64);
const NOW = '2026-12-08T00:00:00.000Z';

function setup() {
  const db = new Database(':memory:');
  db.exec(SCHEMA);
  const retries = [];
  const dbService = {
    db,
    withBusyRetry(operation) {
      retries.push('retry');
      return operation();
    },
  };
  const service = createLanguageMetadataProposalReviewService({ dbService, now: () => NOW });
  return { db, retries, service };
}

function addProposal(db, { start, status = 'pending' }) {
  return rows.insertProposal(db, {
    proposalKey: `llm:${start}`,
    targetKind: 'generation',
    targetId: 1,
    sourceContentHash: HASH,
    metadataKind: 'foreign-origin',
    surface: 'カレンダー',
    startCodePoint: start,
    endCodePoint: start + 5,
    valueJson: JSON.stringify({ originTerm: 'calendar', originLanguage: 'en' }),
    confidence: 'high',
    status,
    nowUtc: NOW,
  }).proposal;
}

test('inspect refuses an unsupported target and lists jobs and proposals of a valid one', () => {
  const { db, service } = setup();
  try {
    assert.deepEqual(service.inspect({ targetKind: 'card', targetId: 1 }).error, {
      status: 400,
      code: 'LANGUAGE_METADATA_TARGET_INVALID',
      message: 'targetKind and targetId are required',
    });
    assert.equal(service.inspect({ targetKind: 'generation', targetId: Number.NaN }).error.status, 400);

    addProposal(db, { start: 0 });
    const result = service.inspect({ targetKind: 'generation', targetId: 1 });
    assert.equal(result.error, undefined);
    assert.deepEqual(result.jobs, []);
    assert.equal(result.proposals.length, 1);
  } finally {
    db.close();
  }
});

test('decide accepts a pending proposal once, inside the busy retry', () => {
  const { db, retries, service } = setup();
  try {
    const proposal = addProposal(db, { start: 0 });
    const decided = service.decide(String(proposal.id), 'accepted');
    assert.equal(decided.proposal.status, 'accepted');
    assert.deepEqual(retries, ['retry']);

    assert.deepEqual(service.decide(String(proposal.id), 'rejected').error, {
      status: 409,
      code: 'LANGUAGE_METADATA_PROPOSAL_CONFLICT',
      message: 'proposal already decided',
    });
  } finally {
    db.close();
  }
});

test('decide reports a missing or stale proposal without writing', () => {
  const { db, retries, service } = setup();
  try {
    assert.equal(service.decide('999', 'accepted').error.code, 'LANGUAGE_METADATA_PROPOSAL_NOT_FOUND');
    assert.equal(service.decide('999', 'accepted').error.status, 404);

    const stale = addProposal(db, { start: 6, status: 'stale' });
    assert.deepEqual(service.decide(String(stale.id), 'accepted').error, {
      status: 409,
      code: 'LANGUAGE_METADATA_PROPOSAL_STALE',
      message: 'proposal is stale',
    });
    assert.deepEqual(retries, []);
    assert.equal(rows.getProposal(db, stale.id).status, 'stale');
  } finally {
    db.close();
  }
});
