'use strict';

// Application entry for the card library that the HTTP adapters serve: card reads,
// history statistics, duplicate lookup, and the delete-card use case wired to its
// storage and file ports. Routes use this instead of reaching into databaseService.

const dbService = require('../storage/databaseService');
const { deleteRecordFiles } = require('../storage/fileManager');
const { retainedRecordFiles } = require('../storage/db/generations');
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

const cardLibrary = Object.freeze({
  listCards: (filters) => dbService.queryGenerations(filters),
  countCards: (filters) => dbService.getTotalCount(filters),
  getCard: (id) => dbService.getGenerationById(id),
  getCardByFile: (folderName, baseFilename) => dbService.getGenerationByFile(folderName, baseFilename),
  searchCards: (query, limit) => dbService.fullTextSearch(query, limit),
  listRecentCards: (limit) => dbService.getRecentGenerations(limit),
  getStatistics: (filters) => dbService.getStatistics(filters),
  findDuplicates: (phrase, cardType) => dbService.findDuplicateGenerations(phrase, cardType),
  deleteCard,
  deleteOrphanFiles: (folder, base) => cleanupFiles(folder, base),
});

module.exports = { cardLibrary };
