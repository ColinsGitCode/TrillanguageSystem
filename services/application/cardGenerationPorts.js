'use strict';

const { PerformanceMonitor } = require('../observability/observabilityService');
const { renderHtmlFromMarkdown, prepareMarkdownForCard } = require('../generation/htmlRenderer');
const { postProcessGeneratedContent } = require('../generation/contentPostProcessor');
const { enforceJapaneseHeadwordInMarkdown } = require('../generation/japaneseHeadwordGuard');
const {
  cleanupGenerationArtifacts,
  createGenerationStagingArea,
  publishStagedGeneration,
  saveGeneratedFiles,
} = require('../storage/fileManager');
const { generateAudioBatch } = require('../generation/ttsService');
const { generateWithProvider } = require('../generation/cardGenerationService');
const dbService = require('../storage/databaseService');
const {
  createPronunciationService,
} = require('../pronunciation/pronunciationService');
const languageMetadataRuntime = require('../languageMetadata/runtime');
const { prepareInsertData } = require('../storage/databaseHelpers');
const { buildE2EGenerateResult } = require('../../lib/e2eFixtures');
const { buildAdmissionTags } = require('../dataPreparation/cardTagging');
const { buildOnlineStudyUnits } = require('../learning/application/materializeStudyItems');
const {
  assertDuplicatePolicy,
  validateCardAdmission,
  validatePersistedAdmission,
} = require('./cardAdmission');
const {
  validateGeneratedContent,
  normalizeAudioTasks,
  resolveCardAudioTasks,
  buildPersistedAudioTasks,
} = require('../../lib/generationHelpers');
const {
  DEFAULT_DEEPSEEK_MODEL,
  E2E_TEST_MODE,
  LANGUAGE_METADATA_A2_ENABLED,
  PRONUNCIATION_LEGACY_RUBY_READER_ENABLED,
  normalizeCardType,
  normalizeSourceMode,
} = require('../../lib/serverConfig');
const log = require('../../lib/logger').child({ module: 'app/card-generation' });

const ACTIVE_GENERATE_PROVIDER = 'deepseek';
const pronunciationService = createPronunciationService({
  dbService,
  legacyReaderEnabled: PRONUNCIATION_LEGACY_RUBY_READER_ENABLED,
});

const cardGenerationPorts = {
  activeProvider: ACTIVE_GENERATE_PROVIDER,
  defaultModel: DEFAULT_DEEPSEEK_MODEL,
  e2eTestMode: E2E_TEST_MODE,
  log,
  createPerformanceMonitor: () => new PerformanceMonitor().start(),
  buildFixtureResult: buildE2EGenerateResult,
  generateWithProvider,
  postProcessGeneratedContent: (content) => postProcessGeneratedContent(content, {
    removeInlineLoanwordAnnotations: LANGUAGE_METADATA_A2_ENABLED,
  }),
  enforceJapaneseHeadwordInMarkdown,
  validateGeneratedContent,
  resolveCardAudioTasks,
  prepareMarkdownForCard,
  renderHtmlFromMarkdown,
  createGenerationStagingArea,
  saveGeneratedFiles,
  publishStagedGeneration,
  cleanupGenerationArtifacts,
  hasTtsEndpoint: () => Boolean(process.env.TTS_EN_ENDPOINT || process.env.TTS_JA_ENDPOINT),
  normalizeAudioTasks,
  generateAudioBatch,
  buildPersistedAudioTasks,
  buildAdmissionTags,
  buildStudyUnits: buildOnlineStudyUnits,
  validateCardAdmission,
  validatePersistedAdmission,
  assertDuplicatePolicy,
  prepareInsertData,
  insertGeneration: (data) => dbService.insertGeneration(data),
  persistPronunciation: (generationId) => pronunciationService.ensureGeneration(generationId),
  enqueueLanguageMetadata: (generationId) => languageMetadataRuntime.enqueueGeneration(generationId),
  deleteGeneration: (generationId) => dbService.deleteGeneration(generationId),
  getGenerationById: (generationId) => dbService.getGenerationById(generationId),
  listCardTags: (generationId) => dbService.listCardTags(generationId, { includeSuppressed: true }),
  findDuplicateGenerations: (phrase, cardType) => dbService.findDuplicateGenerations(phrase, cardType),
  insertError: (data) => dbService.insertError(data),
  normalizeCardType,
  normalizeSourceMode,
};

module.exports = { cardGenerationPorts, ACTIVE_GENERATE_PROVIDER };
