'use strict';

const glossary = require('../storage/db/localGlossary');
const dictionary = require('../storage/db/localDictionary');
const feedback = require('../storage/db/localGlossaryFeedback');
const { bindRepository } = require('../storage/repositoryBinding');

// Data access for confirmed glossary entries and proposals, the imported dictionaries,
// DIC-R2 lookup feedback, and the read-only lookup sources outside those tables.
function createLocalGlossaryStore({ dbService }) {
  return bindRepository(dbService, {
    reads: {
      findActiveEntry: glossary.findActiveEntry,
      findDictionaryEntries: dictionary.findEntries,
      findProposalByKey: glossary.findProposalByKey,
      getEntry: glossary.getEntry,
      getEntryStats: glossary.getEntryStats,
      getOutcomeStats: feedback.getOutcomeStats,
      getProposal: glossary.getProposal,
      listCurrentTextbookExpressionTexts: glossary.listCurrentTextbookExpressionTexts,
      listDictionarySourceStats: dictionary.listSourceStats,
      listEntries: glossary.listEntries,
      listProblemTerms: feedback.listProblemTerms,
      listRecentHistoryCards: glossary.listRecentHistoryCards,
    },
    writes: {
      archiveEntry: glossary.archiveEntry,
      createEntry: glossary.createEntry,
      createProposal: glossary.createProposal,
      decideProposal: glossary.decideProposal,
      recordLookupEvent: feedback.recordEvent,
      restoreEntry: glossary.restoreEntry,
      updateEntry: glossary.updateEntry,
    },
  });
}

module.exports = { createLocalGlossaryStore };
