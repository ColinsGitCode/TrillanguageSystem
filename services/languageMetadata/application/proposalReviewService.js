'use strict';

const { createLanguageMetadataStore } = require('../languageMetadataStore');

const TARGET_KINDS = new Set(['generation', 'textbook_expression']);

function reviewError(status, code, message) {
  return { status, code, message };
}

// Read-only inspection of a target's jobs and proposals, and the human accept/reject
// decision. A decision is optimistic: only a pending proposal can be decided, so a
// candidate someone else already judged surfaces as a conflict instead of being
// quietly decided again.
function createLanguageMetadataProposalReviewService({
  dbService,
  store = createLanguageMetadataStore({ dbService }),
  now = () => new Date().toISOString(),
}) {
  function inspect({ targetKind, targetId }) {
    if (!TARGET_KINDS.has(targetKind) || !Number.isSafeInteger(targetId) || targetId <= 0) {
      return {
        error: reviewError(400, 'LANGUAGE_METADATA_TARGET_INVALID', 'targetKind and targetId are required'),
      };
    }
    return {
      jobs: store.listJobs({ targetKind, targetId }),
      proposals: store.listProposals({ targetKind, targetId }),
    };
  }

  function decide(proposalId, status) {
    const proposal = store.getProposal(proposalId);
    if (!proposal) {
      return { error: reviewError(404, 'LANGUAGE_METADATA_PROPOSAL_NOT_FOUND', 'proposal not found') };
    }
    if (proposal.status === 'stale') {
      return { error: reviewError(409, 'LANGUAGE_METADATA_PROPOSAL_STALE', 'proposal is stale') };
    }
    const decided = store.decideProposal({
      id: proposal.id,
      expectedStatus: 'pending',
      status,
      decidedBy: 'user',
      nowUtc: now(),
    });
    if (!decided) {
      return { error: reviewError(409, 'LANGUAGE_METADATA_PROPOSAL_CONFLICT', 'proposal already decided') };
    }
    return { proposal: decided };
  }

  return { decide, inspect };
}

module.exports = { createLanguageMetadataProposalReviewService };
