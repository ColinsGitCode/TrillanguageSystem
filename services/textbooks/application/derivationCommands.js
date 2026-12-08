'use strict';

// Selection derivations: a learner selects text in a published expression and
// asks for a trilingual or grammar card. One derivation exists per expression,
// normalized selection and target card type; the generation job that builds
// the card is linked to it afterwards.

const textbooks = require('../../storage/db/textbooks');
const { textbookError } = require('../textbookErrors');
const { nowIso, sha256 } = require('../domain/textbookHashing');

function json(value) {
  return JSON.stringify(value ?? {});
}

function normalizeTargetCardType(value) {
  const cardType = String(value || '').trim();
  if (!['trilingual', 'grammar_ja'].includes(cardType)) {
    throw textbookError('TEXTBOOK_DERIVATION_TARGET_UNSUPPORTED', 400);
  }
  return cardType;
}

function normalizeSelectionLanguage(value, selectionText) {
  const language = String(value || '').trim();
  if (['en', 'ja'].includes(language)) return language;
  return /[぀-ヿ㐀-鿿]/u.test(String(selectionText || '')) ? 'ja' : 'en';
}

function normalizeSelectionText(value) {
  const text = String(value || '').replace(/\s+/gu, ' ').trim();
  if (!text) throw textbookError('TEXTBOOK_DERIVATION_SELECTION_REQUIRED', 400);
  if (text.length > 240) throw textbookError('TEXTBOOK_DERIVATION_SELECTION_TOO_LONG', 400);
  return text;
}

// The Cards Factory folder that receives cards derived from one Track.
function textbookDerivationFolder(expression) {
  const courseKey = String(expression?.course_key || 'course')
    .replace(/[^a-z0-9._-]+/giu, '-')
    .replace(/^-+|-+$/gu, '') || 'course';
  return `Textbook-${courseKey}-Track-${String(expression?.track_number || 0).padStart(2, '0')}`;
}

function previewDerivation(db, expressionId, input = {}) {
  const expression = textbooks.getCurrentExpressionRevision(db, expressionId);
  if (!expression || expression.lifecycle !== 'active') {
    throw textbookError('TEXTBOOK_EXPRESSION_NOT_FOUND', 404);
  }
  if (expression.track_status !== 'published') {
    throw textbookError('TEXTBOOK_TRACK_NOT_PUBLISHED', 409);
  }
  const selectionText = normalizeSelectionText(input.selectionText);
  const selectionLanguage = normalizeSelectionLanguage(input.selectionLanguage, selectionText);
  const targetCardType = normalizeTargetCardType(input.targetCardType);
  if (targetCardType === 'grammar_ja' && selectionLanguage !== 'ja') {
    throw textbookError('TEXTBOOK_DERIVATION_TARGET_LANGUAGE_MISMATCH', 400);
  }
  const selectionHash = sha256(`${selectionLanguage}:${selectionText}`);
  const existing = textbooks.findDerivation(db, expression.expression_id, selectionHash, targetCardType);
  const targetPhrase = targetCardType === 'grammar_ja'
    ? selectionText
    : `${selectionText} / ${selectionLanguage === 'ja' ? expression.official_en_text : expression.official_ja_text}`;
  return {
    expression,
    derivation: existing,
    request: {
      expressionId: Number(expression.expression_id),
      sourceExpressionRevisionId: Number(expression.id),
      selectionLanguage,
      selectionText,
      selectionHash,
      targetCardType,
      targetPhrase,
    },
  };
}

function createDerivation(db, expressionId, input = {}) {
  const timestamp = nowIso();
  const preview = previewDerivation(db, expressionId, input);
  const requestContext = {
    schemaVersion: 1,
    courseKey: preview.expression.course_key,
    trackId: Number(preview.expression.track_id),
    trackNumber: Number(preview.expression.track_number),
    expressionKey: preview.expression.expression_key,
    official: {
      en: preview.expression.official_en_text,
      ja: preview.expression.official_ja_text,
    },
    zhCue: preview.expression.zh_cue_text,
  };
  const txn = db.transaction(() => {
    textbooks.upsertDerivation(db, {
      expressionId: preview.request.expressionId,
      sourceExpressionRevisionId: preview.request.sourceExpressionRevisionId,
      selectionLanguage: preview.request.selectionLanguage,
      selectionText: preview.request.selectionText,
      selectionHash: preview.request.selectionHash,
      targetCardType: preview.request.targetCardType,
      status: 'pending',
      requestContextJson: json(requestContext),
      timestamp,
    });
    const derivation = textbooks.findDerivation(
      db,
      preview.request.expressionId,
      preview.request.selectionHash,
      preview.request.targetCardType
    );
    return { ...preview, derivation };
  });
  return txn();
}

function attachDerivationJob(db, derivationId, jobId) {
  const timestamp = nowIso();
  const changes = textbooks.setDerivationJob(db, derivationId, { jobId, status: 'running', timestamp });
  if (!changes) throw textbookError('TEXTBOOK_DERIVATION_NOT_FOUND', 404);
  return textbooks.getDerivation(db, derivationId);
}

module.exports = {
  attachDerivationJob,
  createDerivation,
  previewDerivation,
  textbookDerivationFolder,
};
