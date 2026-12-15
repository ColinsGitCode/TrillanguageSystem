'use strict';

// Application entry for the card library that the HTTP adapters serve: card reads,
// history statistics, duplicate lookup, and the delete-card use case wired to its
// storage and file ports. Routes use this instead of reaching into databaseService.

const dbService = require('../storage/databaseService');
const { deleteRecordFiles } = require('../storage/fileManager');
const { listDuplicateCandidates, retainedRecordFiles } = require('../storage/db/generations');
const { normalizeTagValue } = require('../../lib/cardContent');
const { createDeleteCardUseCase } = require('./deleteCard');
const log = require('../../lib/logger').child({ module: 'app/delete-card' });

function cleanupFiles(folder, base, exactPaths, onError) {
  return deleteRecordFiles(folder, base, {
    exactPaths,
    onError,
    retainedFiles: (dir, name, paths) => retainedRecordFiles(dbService.db, dir, name, paths),
  });
}

const deleteCard = createDeleteCardUseCase({
  getGenerationById: (id) => dbService.getGenerationById(id),
  deleteGenerationWithLearningState: (id) => dbService.deleteGenerationWithLearningState(id),
  deleteRecordFiles: cleanupFiles,
  log,
});

const MAX_EXISTING_PHRASE_QUERY = 60;

// Which of these phrases already have a card of this type, compared the way the duplicate
// check compares them (normalized phrase, same card type), so a phrase reported here is
// exactly one that card creation would refuse. Returns the phrases as they were passed in.
function findExistingPhrases(phrases, cardType = 'trilingual') {
  if (!Array.isArray(phrases)) return [];
  const wanted = [...new Set(phrases.map((phrase) => String(phrase || '').trim()).filter(Boolean))]
    .slice(0, MAX_EXISTING_PHRASE_QUERY);
  if (!wanted.length) return [];
  const existing = new Set(
    listDuplicateCandidates(dbService.db, cardType).map((row) => normalizeTagValue(row.phrase))
  );
  return wanted.filter((phrase) => existing.has(normalizeTagValue(phrase)));
}

const cardLibrary = Object.freeze({
  listCards: (filters) => dbService.queryGenerations(filters),
  countCards: (filters) => dbService.getTotalCount(filters),
  getCard: (id) => dbService.getGenerationById(id),
  getCardByFile: (folderName, baseFilename) => dbService.getGenerationByFile(folderName, baseFilename),
  searchCards: (query, limit) => dbService.fullTextSearch(query, limit),
  listRecentCards: (limit) => dbService.getRecentGenerations(limit),
  getStatistics: (filters) => dbService.getStatistics(filters),
  findDuplicates: (phrase, cardType) => dbService.findDuplicateGenerations(phrase, cardType),
  findExistingPhrases,
  deleteCard,
  deleteOrphanFiles: (folder, base) => cleanupFiles(folder, base),
});

module.exports = { cardLibrary };
