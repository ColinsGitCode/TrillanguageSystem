'use strict';

// JLM proposal inspection and human adjudication, gated by
// LANGUAGE_METADATA_ENABLED, which defaults to off.

const express = require('express');
const dbService = require('../services/storage/databaseService');
const { LANGUAGE_METADATA_ENABLED } = require('../lib/serverConfig');
const languageMetadataRuntime = require('../services/languageMetadata/runtime');
const {
  createLanguageMetadataCorrectionService,
} = require('../services/languageMetadata/application/correctionService');
const {
  createLanguageMetadataProposalReviewService,
} = require('../services/languageMetadata/application/proposalReviewService');

const router = express.Router();
const correctionService = createLanguageMetadataCorrectionService({ dbService });
const reviewService = createLanguageMetadataProposalReviewService({ dbService });

function sendReviewError(res, error) {
  return res.status(error.status).json({ error: error.message, code: error.code });
}

function enabled(req, res, next) {
  if (!LANGUAGE_METADATA_ENABLED) {
    return res.status(404).json({ error: 'language metadata is disabled', code: 'LANGUAGE_METADATA_DISABLED' });
  }
  return next();
}

router.get('/api/language-metadata', enabled, (req, res, next) => {
  try {
    const result = reviewService.inspect({
      targetKind: String(req.query.targetKind || 'generation'),
      targetId: Number(req.query.targetId),
    });
    if (result.error) return sendReviewError(res, result.error);
    return res.json({ success: true, jobs: result.jobs, proposals: result.proposals });
  } catch (error) { return next(error); }
});

function decide(status) {
  return (req, res, next) => {
    try {
      const result = reviewService.decide(req.params.id, status);
      if (result.error) return sendReviewError(res, result.error);
      return res.json({ success: true, proposal: result.proposal });
    } catch (error) { return next(error); }
  };
}

router.post('/api/language-metadata/proposals/:id/accept', enabled, decide('accepted'));
router.post('/api/language-metadata/proposals/:id/reject', enabled, decide('rejected'));

// Manual compensation for the rare case where the original post-persist hand-
// off could not create a job. The operation is idempotent on the generation's
// content hash and never invokes the provider inside this request.
router.post('/api/language-metadata/jobs', enabled, (req, res, next) => {
  try {
    const generationId = Number(req.body?.generationId);
    if (!Number.isSafeInteger(generationId) || generationId <= 0) {
      return res.status(400).json({
        error: 'generationId is required',
        code: 'LANGUAGE_METADATA_TARGET_INVALID',
      });
    }
    const result = languageMetadataRuntime.enqueueGeneration(generationId);
    const status = result.status === 'queued' ? 202 : 200;
    return res.status(status).json({ success: true, ...result });
  } catch (error) { return next(error); }
});

// A human correction is an accepted proposal with origin='human'. That is what
// puts it above the curated dictionary in the read order, and it is why a wrong
// curated entry can be overridden without editing the shipped dictionary file.
router.post('/api/language-metadata/corrections', enabled, (req, res, next) => {
  try {
    const result = correctionService.correct(req.body || {});
    return res.status(result.created ? 201 : 200).json({ success: true, ...result });
  } catch (error) { return next(error); }
});

module.exports = router;
