'use strict';

const path = require('node:path');
const { cardGenerationPorts } = require('./cardGenerationPorts');
const { CardAdmissionError, normalizeDuplicatePolicy } = require('./cardAdmission');
const { resolveGenerationOrigin } = require('./generationOrigin');

class GenerationCommandError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GenerationCommandError';
    this.code = 'GENERATION_COMMAND_INVALID';
    this.status = 400;
  }
}

class GenerationValidationError extends Error {
  constructor(details, prompt, llmOutput) {
    super('Validation failed');
    this.name = 'GenerationValidationError';
    this.code = 'GENERATION_VALIDATION_FAILED';
    this.status = 422;
    this.details = details;
    this.prompt = prompt;
    this.llmOutput = llmOutput;
  }
}

function normalizeCommand(command, ports) {
  const phrase = String(command?.phrase || '').trim();
  if (!phrase) throw new GenerationCommandError('Phrase required');
  const sourceMode = ports.normalizeSourceMode(command.sourceMode);

  return {
    phrase,
    cardType: ports.normalizeCardType(command.cardType),
    sourceMode,
    ...resolveGenerationOrigin({ sourceMode, targetFolder: command.targetFolder, sourceContext: command.sourceContext }),
    duplicatePolicy: normalizeDuplicatePolicy(command.duplicatePolicy),
    requestedProvider: command.requestedProvider || ports.activeProvider,
    modelOverride: command.modelOverride || ports.defaultModel,
  };
}

function recordExecutionError(ports, command, error) {
  try {
    ports.insertError({
      phrase: command?.phrase || 'unknown',
      llmProvider: command?.requestedProvider || ports.activeProvider,
      requestId: null,
      errorType: error.name || 'UnknownError',
      errorMessage: error.message,
      errorStack: error.stack,
      prompt: null,
      llmResponse: null,
      validationErrors: null,
    });
  } catch (dbError) {
    ports.log.error({ err: dbError }, 'error insert failed');
  }
}

function recordMetadataEnqueueError(ports, command, generationId, error) {
  try {
    ports.insertError({
      phrase: command?.phrase || 'unknown',
      llmProvider: command?.requestedProvider || ports.activeProvider,
      requestId: `language-metadata:${generationId}`,
      errorType: 'LANGUAGE_METADATA_JOB_NOT_CREATED',
      errorMessage: error.message || 'language metadata job could not be created',
      errorStack: error.stack || null,
      prompt: null,
      llmResponse: null,
      validationErrors: null,
    });
  } catch (dbError) {
    ports.log.error({ err: dbError, generationId }, 'language metadata enqueue error insert failed');
  }
}

function createCardGenerationUseCase(customPorts = {}) {
  const ports = { ...cardGenerationPorts, ...customPorts };

  return async function executeCardGeneration(command, context = {}) {
    let normalizedCommand;
    let staging = null;
    let publishedPaths = [];
    let generationId = null;
    try {
      normalizedCommand = normalizeCommand(command, ports);
      const {
        phrase,
        cardType,
        sourceMode,
        targetFolder,
        sourceContext,
        duplicatePolicy,
        requestedProvider,
        modelOverride,
      } = normalizedCommand;
      const perf = context.performanceMonitor || ports.createPerformanceMonitor();
      const e2eTestMode = context.e2eTestMode ?? ports.e2eTestMode;
      const duplicates = ports.findDuplicateGenerations(phrase, cardType);
      const duplicateAdmission = ports.assertDuplicatePolicy({ cardType, duplicates, duplicatePolicy });

      const generation = e2eTestMode
        ? ports.buildFixtureResult({ phrase, cardType, requestedProvider, sourceMode, targetFolder })
        : await ports.generateWithProvider(phrase, requestedProvider, perf, {
            targetFolder,
            cardType,
            sourceMode,
            modelOverride,
          });
      const { output: content, prompt, observability, baseName, targetDir, folderName } = generation;
      const providerUsed = observability?.metadata?.provider || requestedProvider;
      if (sourceMode === 'selection' && Object.keys(sourceContext).length) {
        observability.metadata = { ...observability.metadata, sourceContext };
      }

      ports.postProcessGeneratedContent(content);
      if (typeof ports.enforceJapaneseHeadwordInMarkdown === 'function') {
        content.markdown_content = await ports.enforceJapaneseHeadwordInMarkdown(
          content.markdown_content,
          { phrase, cardType }
        );
      }
      const validationErrors = ports.validateGeneratedContent(content, {
        allowMissingHtml: true,
        cardType,
      });
      if (validationErrors.length) {
        throw new GenerationValidationError(validationErrors, prompt, content);
      }

      content.audio_tasks = ports.resolveCardAudioTasks(content, cardType);
      const preparedMarkdown = await ports.prepareMarkdownForCard(content.markdown_content, {
        baseName,
        audioTasks: content.audio_tasks,
        legacyRuby: false,
      });
      content.markdown_content = preparedMarkdown;
      content.html_content = await ports.renderHtmlFromMarkdown(preparedMarkdown, {
        baseName,
        audioTasks: content.audio_tasks,
      });

      staging = ports.createGenerationStagingArea({ targetDir, folderName, baseName });
      perf.mark('fileSave');
      const stagedResult = ports.saveGeneratedFiles(phrase, content, {
        baseName,
        targetDir: staging.stagingDir,
        folderName,
        cardType,
        sourceMode,
        ...(sourceMode === 'selection' ? { sourceContext } : {}),
      });

      let audio = null;
      let pronunciation = null;
      let persistedAudioTasks = [];
      if (!e2eTestMode && ports.hasTtsEndpoint() && content.audio_tasks.length) {
        const audioTasks = ports.normalizeAudioTasks(content.audio_tasks, stagedResult.baseName);
        audio = await ports.generateAudioBatch(audioTasks, {
          outputDir: stagedResult.targetDir,
          baseName: stagedResult.baseName,
        });
      }

      const normalizedAudioTasks = ports.normalizeAudioTasks(content.audio_tasks, stagedResult.baseName);
      const admission = ports.validateCardAdmission({
        generation: {
          phrase,
          cardType,
          sourceMode,
          markdownContent: content.markdown_content,
        },
        audioTasks: normalizedAudioTasks,
        audio,
        e2eTestMode,
        ttsConfigured: ports.hasTtsEndpoint(),
      });

      const published = ports.publishStagedGeneration(staging);
      publishedPaths = published.publishedPaths;
      const result = {
        ...stagedResult,
        targetDir,
        absPaths: published.absPaths,
      };
      if (audio) {
        audio = {
          ...audio,
          results: (audio.results || []).map((item) => ({
            ...item,
            filePath: path.join(targetDir, path.basename(item.filePath)),
          })),
        };
      }
      persistedAudioTasks = ports.buildPersistedAudioTasks(normalizedAudioTasks, audio);

      perf.mark('audioGenerate');
      observability.performance = perf.end();

      try {
        const dbData = ports.prepareInsertData({
          phrase,
          provider: providerUsed,
          model: observability.metadata?.model || providerUsed,
          folderName,
          baseName: result.baseName,
          filePaths: {
            md: result.absPaths.md,
            html: result.absPaths.html,
            meta: result.absPaths.meta,
          },
          content,
          observability,
          prompt,
          audioTasks: persistedAudioTasks,
          cardType,
          sourceMode,
        });
        dbData.cardTags = ports.buildAdmissionTags(dbData.generation);
        if (dbData.cardTags.some((tag) => tag.namespace === 'qa' && tag.normalizedValue === 'test-artifact-candidate')) {
          admission.status = 'review-required';
        }
        dbData.learningAdmission = {
          status: admission.status === 'review-required' ? 'unresolved' : 'eligible',
          contentHash: admission.contentHash,
          reasons: admission.status === 'review-required'
            ? ['test-artifact-review-pending']
            : ['online-admission-passed'],
          decisionVersion: 'card-admission-v1',
          stateVersion: 'learning-admission-v1',
          disposition: admission.status === 'review-required' ? 'exclude' : 'create-items',
        };
        dbData.learningAdmission.studyUnits = ports.buildStudyUnits({
          cardType: dbData.generation.cardType,
          admissionStatus: dbData.learningAdmission.status,
          markdown: dbData.generation.markdownContent,
        });
        const save = () => {
          const id = ports.insertGeneration(dbData);
          // Direct HTTP generation still uses the existing compensating cleanup.
          if (!context.commitGeneration) generationId = id;
          ports.validatePersistedAdmission({
            generation: ports.getGenerationById(id),
            tags: ports.listCardTags(id),
            expectedHash: admission.contentHash,
            expectedAudioRows: e2eTestMode ? 0 : normalizedAudioTasks.length,
          });
          return {
            success: true, generationId: id, result, observability, admission,
            provider_used: providerUsed, card_type: cardType, source_mode: sourceMode,
            duplicate_policy: duplicateAdmission.policy,
          };
        };
        generationId = context.commitGeneration ? context.commitGeneration(save) : save().generationId;
        ports.log.info({ generationId }, 'inserted generation');
        if (typeof ports.persistPronunciation === 'function') {
          try {
            pronunciation = await ports.persistPronunciation(generationId);
          } catch (pronunciationError) {
            pronunciation = {
              status: 'deferred',
              code: pronunciationError.code || 'PRONUNCIATION_PROJECTION_FAILED',
            };
            if (typeof ports.log.warn === 'function') {
              ports.log.warn({ generationId, code: pronunciation.code }, 'pronunciation projection deferred');
            } else {
              ports.log.error({ generationId, code: pronunciation.code }, 'pronunciation projection deferred');
            }
          }
        }
        if (typeof ports.enqueueLanguageMetadata === 'function') {
          // JLM-A0 shadow. This call performs only a synchronous durable hand-off;
          // DeepSeek is invoked later by the language-metadata worker. The queue
          // result stays out of the public generation response envelope.
          //
          // The outcome is intentionally NOT added to the returned envelope:
          // routes/generate.js sends that object straight to the client, and a
          // shadow stage that displays nothing must not change a public API
          // shape. Results are inspected via GET /api/language-metadata.
          try {
            const enqueueResult = ports.enqueueLanguageMetadata(generationId);
            if (enqueueResult && typeof enqueueResult.then === 'function') {
              Promise.resolve(enqueueResult).catch((metadataError) => {
                recordMetadataEnqueueError(ports, normalizedCommand, generationId, metadataError);
                (ports.log.warn || ports.log.error).call(ports.log,
                  { generationId, code: metadataError.code || 'LANGUAGE_METADATA_JOB_NOT_CREATED' },
                  'language metadata enqueue failed'
                );
              });
            }
          } catch (metadataError) {
            recordMetadataEnqueueError(ports, normalizedCommand, generationId, metadataError);
            (ports.log.warn || ports.log.error).call(ports.log,
              { generationId, code: metadataError.code || 'LANGUAGE_METADATA_JOB_NOT_CREATED' },
              'language metadata enqueue failed'
            );
          }
        }
      } catch (dbError) {
        ports.log.error({ err: dbError }, 'database insert failed');
        throw dbError;
      }

      return {
        success: true,
        card_type: cardType,
        source_mode: sourceMode,
        provider_requested: requestedProvider,
        provider_used: providerUsed,
        fallback: generation.fallback || null,
        duplicate_policy: duplicateAdmission.policy,
        generationId,
        result,
        audio,
        pronunciation,
        prompt,
        llm_output: content,
        observability,
        admission,
      };
    } catch (error) {
      // Never remove an accepted card once its job has durably completed.
      if (generationId && context.commitGeneration) throw error;
      if (generationId) {
        try {
          ports.deleteGeneration(generationId);
        } catch (cleanupError) {
          ports.log.error({ err: cleanupError, generationId }, 'failed to roll back rejected generation');
        }
      }
      try {
        ports.cleanupGenerationArtifacts({
          stagingDir: staging?.stagingDir,
          stagingRoot: staging?.stagingRoot,
          publishedPaths,
        });
      } catch (cleanupError) {
        ports.log.error({ err: cleanupError }, 'failed to clean rejected generation files');
      }
      if (
        !(error instanceof GenerationCommandError)
        && !(error instanceof GenerationValidationError)
        && !(error instanceof CardAdmissionError)
      ) {
        recordExecutionError(ports, normalizedCommand || command, error);
      }
      throw error;
    }
  };
}

const executeCardGeneration = createCardGenerationUseCase();

module.exports = {
  executeCardGeneration,
  createCardGenerationUseCase,
  GenerationCommandError,
  GenerationValidationError,
  CardAdmissionError,
};
