'use strict';

const languageMetadata = require('../storage/db/languageMetadata');
const { bindRepository } = require('../storage/repositoryBinding');

// Data access for JLM extraction jobs and proposals.
function createLanguageMetadataStore({ dbService }) {
  return bindRepository(dbService, {
    reads: {
      getProposal: languageMetadata.getProposal,
      listJobs: languageMetadata.listJobs,
      listProposals: languageMetadata.listProposals,
    },
    writes: {
      claimNextJob: languageMetadata.claimNextJob,
      decideProposal: languageMetadata.decideProposal,
      ensureJob: languageMetadata.ensureJob,
      finishJob: languageMetadata.finishJob,
      insertProposal: languageMetadata.insertProposal,
      markJobRunning: languageMetadata.markJobRunning,
      markStaleForOtherHashes: languageMetadata.markStaleForOtherHashes,
      recoverRunningJobs: languageMetadata.recoverRunningJobs,
    },
  });
}

module.exports = { createLanguageMetadataStore };
