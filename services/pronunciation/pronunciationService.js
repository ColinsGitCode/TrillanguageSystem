'use strict';

const { createDictionaryReader } = require('./pronunciationPorts');
const { createPronunciationDocumentStore } = require('./application/pronunciationDocuments');
const languageMetadataRows = require('../storage/db/languageMetadata');
const textbookRevisions = require('../storage/db/textbookWorkflow');
const {
  toHiragana,
  stripMarkdownToJapaneseText,
  isUnresolvedHanResidue,
  locateJapaneseSegments,
  japaneseMarkupForLegacyReader,
} = require('./japaneseSegments');
const {
  ANALYZER_VERSION,
  PROJECTION_VERSION,
  sha256,
  sourceHash,
  buildTokens,
  documentHash,
  localizePronunciationProjection,
} = require('./tokenBuilder');
const {
  correctionError,
  buildCorrection,
  correctionRequestBody,
} = require('./corrections');

// JLM-A1 consumption order (D0 §3.1):
//   human correction > curated dictionary > accepted LLM > pending LLM > none
// Only proposals bound to the body version being read take part; anything on
// an older hash is stale and must never be shown as current.
const ORIGIN_TIER_RANK = { human: 4, curated: 3, accepted: 2, pending: 1 };

function proposalTier(proposal) {
  if (proposal.status === 'accepted') return proposal.origin === 'human' ? 'human' : 'accepted';
  if (proposal.status === 'pending') return 'pending';
  return null;
}

function targetNotFound(message) {
  const error = new Error(message);
  error.code = 'PRONUNCIATION_TARGET_NOT_FOUND';
  error.status = 404;
  return error;
}

function ephemeralDocument(payload) {
  return {
    id: null,
    persisted: false,
    targetKind: payload.targetKind,
    targetId: payload.targetId,
    sourceContentHash: payload.sourceContentHash,
    projectionVersion: payload.projectionVersion,
    status: payload.status,
    analyzerVersion: payload.analyzerVersion,
    dictionaryVersion: payload.dictionaryVersion,
    documentHash: payload.documentHash,
    revision: 0,
    createdAtUtc: null,
    updatedAtUtc: null,
  };
}

function textbookExpressionSourceHash(record) {
  return record.ja_unit_hash && /^[a-f0-9]{64}$/u.test(record.ja_unit_hash)
    ? record.ja_unit_hash
    : sourceHash(record.official_ja_text || '');
}

function createPronunciationService({
  dbService,
  dictionaryReader = createDictionaryReader(),
  now = () => new Date().toISOString(),
  legacyReaderEnabled = true,
  documentStore = dbService ? createPronunciationDocumentStore({ dbService }) : null,
} = {}) {
  if (!dbService) throw new TypeError('PronunciationService requires dbService');
  const acceptedOrigins = new Map(dictionaryReader.entries()
    .filter((entry) => entry.foreignOrigin?.term)
    .map((entry) => [entry.surface, entry.foreignOrigin]));

  function readForeignOriginByRange(target) {
    if (!target) return new Map();
    const winners = new Map();
    for (const proposal of languageMetadataRows.listProposals(dbService.db, {
      targetKind: target.targetKind,
      targetId: target.targetId,
      sourceContentHash: target.sourceContentHash,
    })) {
      const tier = proposalTier(proposal);
      if (!tier || proposal.metadataKind !== 'foreign-origin') continue;
      const key = `${proposal.startCodePoint}:${proposal.endCodePoint}`;
      const current = winners.get(key);
      // Proposals are ordered oldest first. Higher authority wins; at the same
      // authority, the latest proposal wins so a second human correction
      // actually replaces the displayed value while preserving both facts.
      if (current && ORIGIN_TIER_RANK[current.tier] > ORIGIN_TIER_RANK[tier]) continue;
      winners.set(key, {
        tier,
        proposalId: proposal.id,
        language: proposal.value?.originLanguage || 'en',
        term: proposal.value?.originTerm || '',
        confidence: proposal.confidence,
      });
    }
    return winners;
  }

  function enrichVisibleTokens(tokens, target = null) {
    const byRange = readForeignOriginByRange(target);
    return tokens.map((token) => {
      const proposal = byRange.get(`${token.startCodePoint}:${token.endCodePoint}`);
      const curated = acceptedOrigins.get(token.surface);
      // A curated entry outranks an accepted or pending LLM candidate, but a
      // human correction outranks curated - that is what makes the top of the
      // priority ladder reachable at all.
      const useProposal = proposal
        && (!curated || ORIGIN_TIER_RANK[proposal.tier] > ORIGIN_TIER_RANK.curated);
      if (useProposal) {
        return {
          ...token,
          evidence: {
            ...(token.evidence || {}),
            foreignOrigin: {
              language: proposal.language,
              term: proposal.term,
              source: proposal.tier,
              proposalId: proposal.proposalId,
              confidence: proposal.confidence,
            },
          },
        };
      }
      const foreignOrigin = curated;
      if (!foreignOrigin || token.evidence?.foreignOrigin) return token;
      return {
        ...token,
        evidence: { ...(token.evidence || {}), foreignOrigin },
      };
    });
  }

  function generationRecord(generationId) {
    const record = dbService.getGenerationById(Number(generationId));
    if (!record) throw targetNotFound('Generation not found');
    return record;
  }

  async function buildGenerationProjection(generationId, sourceRecord = null) {
    const record = sourceRecord || generationRecord(generationId);
    const plainText = stripMarkdownToJapaneseText(record.markdown_content);
    const japaneseSegments = locateJapaneseSegments(record.markdown_content, plainText);
    const built = await buildTokens(plainText, {
      dictionaryReader,
      japaneseSegments,
      legacyMarkdown: legacyReaderEnabled ? japaneseMarkupForLegacyReader(record.markdown_content) : null,
    });
    const payload = {
      targetKind: 'generation', targetId: record.id, sourceContentHash: record.content_hash,
      status: built.status, analyzerVersion: ANALYZER_VERSION, dictionaryVersion: dictionaryReader.version(),
      projectionVersion: PROJECTION_VERSION, documentHash: documentHash(built.plainText, built.tokens),
      tokens: built.tokens, now: now(),
    };
    return { record, plainText, payload };
  }

  async function readGeneration(generationId, options = {}) {
    const record = generationRecord(generationId);
    const existing = documentStore.getDocument('generation', record.id, record.content_hash);
    if (existing && !options.refresh) {
      return {
        document: existing,
        tokens: enrichVisibleTokens(documentStore.listTokens(existing.id), {
          targetKind: 'generation',
          targetId: record.id,
          sourceContentHash: record.content_hash,
        }),
        plainText: stripMarkdownToJapaneseText(record.markdown_content),
      };
    }
    const { plainText, payload } = await buildGenerationProjection(generationId, record);
    return { document: ephemeralDocument(payload), tokens: payload.tokens, plainText };
  }

  async function ensureGeneration(generationId, options = {}) {
    const record = generationRecord(generationId);
    const existing = documentStore.getDocument('generation', record.id, record.content_hash);
    if (existing && !options.force) {
      return {
        document: existing,
        tokens: enrichVisibleTokens(documentStore.listTokens(existing.id), {
          targetKind: 'generation',
          targetId: record.id,
          sourceContentHash: record.content_hash,
        }),
        plainText: stripMarkdownToJapaneseText(record.markdown_content),
      };
    }
    const { payload } = await buildGenerationProjection(generationId, record);
    if (existing) return documentStore.updateProjection({ ...payload, documentId: existing.id, expectedRevision: existing.revision });
    return documentStore.createDocument(payload);
  }

  async function getGeneration(generationId, options = {}) {
    return readGeneration(generationId, options);
  }

  function textbookExpressionRecord(expressionId) {
    const record = textbookRevisions.getCurrentExpression(dbService.db, Number(expressionId));
    if (!record) throw targetNotFound('Textbook expression not found');
    return record;
  }

  async function buildTextbookExpressionProjection(expressionId, sourceRecord = null) {
    const record = sourceRecord || textbookExpressionRecord(expressionId);
    const plainText = stripMarkdownToJapaneseText(record.ja_ruby_html || record.official_ja_text || '');
    const sourceContentHash = textbookExpressionSourceHash(record);
    const built = await buildTokens(record.official_ja_text || plainText, {
      dictionaryReader,
      legacyMarkdown: legacyReaderEnabled ? record.ja_ruby_html || null : null,
    });
    const tokens = built.tokens.map((token) => ({
      ...token,
      source: token.source === 'legacy-ruby' ? 'textbook' : token.source,
      ruleVersion: token.source === 'legacy-ruby' ? 'textbook-ruby-v1' : token.ruleVersion,
      status: token.readingHiragana ? 'accepted' : token.status,
      evidence: { ...(token.evidence || {}), source: 'textbook-expression' },
    }));
    const payload = {
      targetKind: 'textbook_expression', targetId: record.expression_id, sourceContentHash,
      status: built.status, analyzerVersion: ANALYZER_VERSION, dictionaryVersion: dictionaryReader.version(),
      projectionVersion: PROJECTION_VERSION, documentHash: documentHash(built.plainText, tokens),
      tokens, now: now(),
    };
    return { record, plainText, sourceContentHash, payload };
  }

  async function readTextbookExpression(expressionId, options = {}) {
    const record = textbookExpressionRecord(expressionId);
    const sourceContentHash = textbookExpressionSourceHash(record);
    const existing = documentStore.getDocument('textbook_expression', record.expression_id, sourceContentHash);
    if (existing && !options.refresh) {
      return {
        document: existing,
        tokens: enrichVisibleTokens(documentStore.listTokens(existing.id)),
        plainText: stripMarkdownToJapaneseText(record.ja_ruby_html || record.official_ja_text || ''),
      };
    }
    const { plainText, payload } = await buildTextbookExpressionProjection(expressionId, record);
    return { document: ephemeralDocument(payload), tokens: payload.tokens, plainText };
  }

  async function ensureTextbookExpression(expressionId, options = {}) {
    const record = textbookExpressionRecord(expressionId);
    const sourceContentHash = textbookExpressionSourceHash(record);
    const existing = documentStore.getDocument('textbook_expression', record.expression_id, sourceContentHash);
    if (existing && !options.force) {
      return {
        document: existing,
        tokens: enrichVisibleTokens(documentStore.listTokens(existing.id)),
        plainText: stripMarkdownToJapaneseText(record.ja_ruby_html || record.official_ja_text || ''),
      };
    }
    const { payload } = await buildTextbookExpressionProjection(expressionId, record);
    if (existing) return documentStore.updateProjection({ ...payload, documentId: existing.id, expectedRevision: existing.revision });
    return documentStore.createDocument(payload);
  }

  async function correct(payload = {}) {
    const targetKind = payload.targetKind || 'generation';
    const document = documentStore.getDocument(targetKind, payload.targetId, payload.sourceContentHash || null);
    if (!document) {
      const error = new Error('Pronunciation document not found');
      error.code = 'PRONUNCIATION_DOCUMENT_NOT_FOUND';
      error.status = 404;
      throw error;
    }
    const payloadJson = JSON.stringify(correctionRequestBody(payload));
    const payloadHash = sha256(payloadJson);
    const existingEvent = documentStore.getCorrectionEvent(String(payload.eventKey || ''));
    if (existingEvent) {
      if (existingEvent.payloadHash !== payloadHash) {
        throw correctionError('PRONUNCIATION_EVENT_CONFLICT', 'Pronunciation correction event conflicts with existing event', 409);
      }
      return documentStore.applyCorrection({
        documentId: document.id,
        tokenKey: payload.tokenKey,
        eventKey: String(payload.eventKey || ''),
        eventType: payload.eventType,
        payloadJson,
        payloadHash,
        expectedRevision: payload.expectedRevision,
        documentHash: document.documentHash,
        tokens: documentStore.listTokens(document.id),
        now: now(),
      });
    }
    const record = targetKind === 'textbook_expression'
      ? textbookRevisions.getCurrentExpression(dbService.db, Number(payload.targetId))
      : dbService.getGenerationById(Number(payload.targetId));
    const plainText = payload.plainText || stripMarkdownToJapaneseText(
      targetKind === 'textbook_expression'
        ? record?.ja_ruby_html || record?.official_ja_text || ''
        : record?.markdown_content || ''
    );
    const tokens = documentStore.listTokens(document.id);
    const correction = buildCorrection(tokens, payload, plainText);
    return documentStore.applyCorrection({
      documentId: document.id,
      tokenKey: payload.tokenKey,
      eventKey: String(payload.eventKey || ''),
      eventType: payload.eventType || 'reading',
      payloadJson,
      payloadHash,
      expectedRevision: payload.expectedRevision,
      documentHash: documentHash(plainText, correction.tokens),
      tokens: correction.tokens,
      status: correction.tokens.some((token) => token.status === 'unresolved') ? 'partial' : 'ready',
      now: now(),
    });
  }

  return {
    ensureGeneration,
    readGeneration,
    getGeneration,
    ensureTextbookExpression,
    readTextbookExpression,
    correct,
    buildTokens: (text, options) => buildTokens(text, { dictionaryReader, ...options }),
    stripMarkdownToJapaneseText,
    locateJapaneseSegments,
    japaneseMarkupForLegacyReader,
    toHiragana,
    documentHash,
    localizeProjection: localizePronunciationProjection,
  };
}

module.exports = {
  ANALYZER_VERSION,
  PROJECTION_VERSION,
  createPronunciationService,
  buildTokens,
  sourceHash,
  stripMarkdownToJapaneseText,
  locateJapaneseSegments,
  japaneseMarkupForLegacyReader,
  toHiragana,
  isUnresolvedHanResidue,
  documentHash,
  localizePronunciationProjection,
};
