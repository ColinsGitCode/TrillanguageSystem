'use strict';

// The daily brief's 已在词库 badge must agree with the duplicate check that card
// creation applies: same normalized phrase, same card type.

const test = require('node:test');
const assert = require('node:assert/strict');
const { resetState, closeServer, dbService } = require('./_harness');
const { cardLibrary } = require('../../services/application/cardLibrary');

function insertCard(phrase, cardType) {
  dbService.insertGeneration({
    generation: {
      phrase,
      phraseLanguage: 'ja',
      cardType,
      sourceMode: 'input',
      llmProvider: 'deepseek',
      llmModel: 'deepseek-v4-pro',
      folderName: '20261215',
      baseFilename: `${cardType}-${phrase}`,
      mdFilePath: '/tmp/existing.md',
      htmlFilePath: '/tmp/existing.html',
      metaFilePath: '/tmp/existing.meta.json',
      markdownContent: `# ${phrase}`,
      enTranslation: null,
      jaTranslation: null,
      zhTranslation: null,
      generationDate: '2026-12-15',
      requestId: `${cardType}-${phrase}`,
    },
    observability: {
      tokensInput: 0, tokensOutput: 0, tokensTotal: 0, tokensCached: 0,
      costInput: 0, costOutput: 0, costTotal: 0, costCurrency: 'USD',
      quotaUsed: null, quotaLimit: null, quotaRemaining: null, quotaResetAt: null, quotaPercentage: null,
      performanceTotalMs: 0, performancePhases: '{}', qualityScore: 0, qualityChecks: '[]',
      qualityDimensions: '{}', qualityWarnings: '[]', promptFull: '', promptParsed: '{}',
      llmOutput: '{}', llmFinishReason: 'STOP', metadata: '{}',
    },
    audioFiles: [],
  });
}

test.before(() => resetState());
test.after(async () => { await closeServer(); });

test('findExistingPhrases matches normalized phrases of the same card type, like the duplicate check', () => {
  insertCard('与野党', 'trilingual');
  insertCard('Diet Session', 'trilingual');
  insertCard('非核三原則', 'grammar_ja');

  const asked = ['与野党 ', 'diet session', '非核三原則', '内閣'];
  const found = cardLibrary.findExistingPhrases(asked, 'trilingual');
  // Phrases come back as the caller wrote them (trimmed), so the page can match its own text.
  assert.deepEqual(found, ['与野党', 'diet session']);
  for (const phrase of found) {
    assert.ok(cardLibrary.findDuplicates(phrase, 'trilingual').length > 0, phrase);
  }
  assert.equal(cardLibrary.findDuplicates('非核三原則', 'trilingual').length, 0);
  assert.deepEqual(cardLibrary.findExistingPhrases([], 'trilingual'), []);
  assert.deepEqual(cardLibrary.findExistingPhrases(null, 'trilingual'), []);
});
