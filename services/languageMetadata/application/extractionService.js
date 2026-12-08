'use strict';

// JLM-A0 shadow extraction.
//
// Runs after a card is already persisted. The request path only enqueues a
// durable job; the provider call is owned by the background worker. The
// contract is narrow and absolute: provider work may fail, but it may never
// roll back or delay card generation.
//
// Extraction produces `pending` proposals only. Nothing is displayed in A0.

const crypto = require('node:crypto');
const {
  SCHEMA_VERSION,
  METADATA_KIND,
  buildProposalKey,
  evaluateExtraction,
  katakanaCandidates,
} = require('../domain/foreignOriginExtraction');
const { createLanguageMetadataStore } = require('../languageMetadataStore');

const EXTRACTION_VERSION = 'jlm-extract-v1';
const PROMPT_VERSION = 'jlm-foreign-origin-prompt-v1';
const MAX_SEGMENTS = 24;

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function buildJobKey({ targetKind, targetId, sourceContentHash, metadataKind, extractionVersion }) {
  return sha256([targetKind, targetId, sourceContentHash, metadataKind, extractionVersion].join('\u0000'));
}

function buildPrompt(segments) {
  const numbered = segments.map((segment, index) => `${index + 1}. ${segment.text}`).join('\n');
  return [
    '你是日语外来语标注助手。下面是若干条日语正文片段，已按 1 开始编号。',
    '请找出其中来自外语的片假名词，并给出它的外语原词。',
    '',
    '严格要求：',
    `- 只输出 JSON，schema_version 固定为 "${SCHEMA_VERSION}"；`,
    '- segment_index 用上面的编号（从 1 开始）；',
    '- surface 必须与正文中出现的片假名完全一致，不要改写、不要补长音；',
    '- occurrence 表示该 surface 在该片段中的第几次出现，从 1 开始；',
    '- origin_language 只能是 en/fr/de/it/es/pt/nl/ru/la 之一；',
    '- confidence 只能是 high/medium/low；',
    '- 不确定的词直接不要输出，不要猜测；',
    '- 不要输出人名、地名等专有名词。',
    '',
    '输出格式：',
    `{"schema_version":"${SCHEMA_VERSION}","items":[{"segment_index":1,"surface":"データ","occurrence":1,"origin_term":"data","origin_language":"en","confidence":"high"}]}`,
    '',
    '日语片段：',
    numbered,
  ].join('\n');
}

function createLanguageMetadataExtractionService({
  dbService,
  llm,
  locateSegments,
  now = () => new Date().toISOString(),
  log = { info() {}, warn() {}, error() {} },
  enabled = false,
  extractionEnabled = false,
  timeoutMs = 20_000,
}) {
  if (!dbService) throw new TypeError('LanguageMetadataExtractionService requires dbService');
  const store = createLanguageMetadataStore({ dbService });

  function generationContext(generationId) {
    const generation = dbService.getGenerationById(generationId);
    if (!generation || !generation.content_hash) return null;
    const segments = (locateSegments(generation.markdown_content) || []).slice(0, MAX_SEGMENTS);
    return {
      generation,
      segments,
      context: {
        targetKind: 'generation',
        targetId: Number(generationId),
        sourceContentHash: generation.content_hash,
        metadataKind: METADATA_KIND,
        extractionVersion: EXTRACTION_VERSION,
      },
    };
  }

  /**
   * Synchronous durable hand-off used by card generation. Provider work never
   * happens here, so this function is bounded by local SQLite operations only.
   */
  function enqueueForGeneration(generationId) {
    if (!enabled) return { status: 'disabled' };
    const resolved = generationContext(generationId);
    if (!resolved) return { status: 'skipped', code: 'TARGET_NOT_FOUND' };
    const { segments, context } = resolved;

    store.markStaleForOtherHashes({ ...context, nowUtc: now() });
    if (!segments.length || !katakanaCandidates(segments).length) {
      return { status: 'skipped', code: 'NO_KATAKANA_CANDIDATE' };
    }

    const job = store.ensureJob({
      ...context,
      jobKey: buildJobKey(context),
      nowUtc: now(),
    });
    if (job.status === 'succeeded') return { status: 'already-done', jobId: job.id };
    if (job.status === 'abandoned' || job.attempts >= job.maxAttempts) {
      return { status: 'abandoned', jobId: job.id };
    }
    return { status: 'queued', jobId: job.id };
  }

  /** Process a job that has already been atomically claimed by the worker. */
  async function processClaimedJob(job) {
    if (!job) return { status: 'skipped', code: 'JOB_NOT_FOUND' };
    const resolved = generationContext(job.targetId);
    if (!resolved) {
      store.finishJob(job.id, {
        status: 'abandoned', lastErrorCode: 'TARGET_NOT_FOUND', nowUtc: now(),
      });
      return { status: 'abandoned', code: 'TARGET_NOT_FOUND', jobId: job.id };
    }

    const { segments, context } = resolved;
    if (context.sourceContentHash !== job.sourceContentHash) {
      store.markStaleForOtherHashes({ ...context, nowUtc: now() });
      store.finishJob(job.id, {
        status: 'abandoned', lastErrorCode: 'SOURCE_CONTENT_CHANGED', nowUtc: now(),
      });
      return { status: 'abandoned', code: 'SOURCE_CONTENT_CHANGED', jobId: job.id };
    }

    let response;
    try {
      response = await llm.generateJson(buildPrompt(segments), {
        thinking: 'disabled',
        timeoutMs,
      });
    } catch (providerError) {
      store.finishJob(job.id, {
        status: 'failed',
        lastErrorCode: providerError.code || 'PROVIDER_ERROR',
        nowUtc: now(),
      });
      return { status: 'failed', code: providerError.code || 'PROVIDER_ERROR', jobId: job.id };
    }

    let payload;
    try {
      payload = JSON.parse(response.text);
    } catch (_parseError) {
      store.finishJob(job.id, {
        status: 'failed', lastErrorCode: 'RESPONSE_NOT_JSON', model: response.model, nowUtc: now(),
      });
      return { status: 'failed', code: 'RESPONSE_NOT_JSON', jobId: job.id };
    }

    const { accepted, rejected } = evaluateExtraction(payload, { ...context, segments });
    const responseHash = sha256(response.text || '');
    let created = 0;
    let conflicts = 0;
    for (const item of accepted) {
      const result = store.insertProposal({
        proposalKey: item.proposalKey || buildProposalKey({ ...context, ...item }),
        jobId: job.id,
        targetKind: context.targetKind,
        targetId: context.targetId,
        sourceContentHash: context.sourceContentHash,
        metadataKind: METADATA_KIND,
        surface: item.surface,
        startCodePoint: item.startCodePoint,
        endCodePoint: item.endCodePoint,
        valueJson: JSON.stringify(item.value),
        confidence: item.confidence,
        origin: 'llm',
        status: 'pending',
        model: response.model || null,
        promptVersion: PROMPT_VERSION,
        responseHash,
        nowUtc: now(),
      });
      if (result.created) created += 1;
      if (result.conflict) conflicts += 1;
    }

    store.finishJob(job.id, {
      status: 'succeeded', model: response.model, promptVersion: PROMPT_VERSION, nowUtc: now(),
    });
    log.info({ generationId: job.targetId, created, rejected: rejected.length, conflicts },
      'language metadata shadow extraction');
    return { status: 'succeeded', jobId: job.id, created, rejected: rejected.length, conflicts };
  }

  /**
   * @returns {Promise<{status: string, code?: string, jobId?: number, created?: number}>}
   *          Always resolves. Callers treat this as advisory only.
   */
  async function extractForGeneration(generationId) {
    let claimedJob = null;
    try {
      const queued = enqueueForGeneration(generationId);
      if (queued.status !== 'queued' || !extractionEnabled) return queued;
      claimedJob = store.markJobRunning(queued.jobId, now());
      if (!claimedJob) return { status: 'busy', jobId: queued.jobId };
      return processClaimedJob(claimedJob);
    } catch (error) {
      if (claimedJob) {
        try {
          store.finishJob(claimedJob.id, {
            status: 'failed',
            lastErrorCode: error.code || 'EXTRACTION_FAILED',
            nowUtc: now(),
          });
        } catch (bookkeepingError) {
          log.error({ generationId, err: bookkeepingError }, 'language metadata job bookkeeping failed');
        }
        return { status: 'failed', code: error.code || 'EXTRACTION_FAILED', jobId: claimedJob.id };
      }
      log.error(
        { generationId, err: error },
        'language metadata job could not be created; extraction result is unrecorded'
      );
      return { status: 'failed', code: 'JOB_NOT_CREATED' };
    }
  }

  return {
    enqueueForGeneration,
    extractForGeneration,
    processClaimedJob,
    EXTRACTION_VERSION,
    PROMPT_VERSION,
    buildJobKey,
    buildPrompt,
  };
}

module.exports = {
  EXTRACTION_VERSION,
  PROMPT_VERSION,
  buildJobKey,
  createLanguageMetadataExtractionService,
};
