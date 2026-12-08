'use strict';

// Application entry for the card library that the HTTP adapters serve: card reads,
// history statistics, duplicate lookup, and the delete-card use case wired to its
// storage and file ports. Routes use this instead of reaching into databaseService.

const dbService = require('../storage/databaseService');
const { deleteRecordFiles } = require('../storage/fileManager');
const { createDeleteCardUseCase } = require('./deleteCard');
const log = require('../../lib/logger').child({ module: 'app/delete-card' });

const deleteCard = createDeleteCardUseCase({
  getGenerationById: (id) => dbService.getGenerationById(id),
  deleteGenerationWithLearningState: (id) => dbService.deleteGenerationWithLearningState(id),
  deleteRecordFiles,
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
});

module.exports = { cardLibrary };
