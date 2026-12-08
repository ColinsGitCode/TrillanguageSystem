'use strict';

const { validateManifestDraft } = require('./manifestValidator');
const { TextbookService } = require('./application/textbookService');

class TextbookImportService {
  constructor({ dbService, textbookService, sourceRoot }) {
    this.dbService = dbService;
    this.textbookService = textbookService || new TextbookService({ dbService });
    this.sourceRoot = sourceRoot;
  }

  async dryRun(payload = {}) {
    const validated = await validateManifestDraft({
      sourceRoot: this.sourceRoot,
      manifestRelativePath: payload.manifestRelativePath,
      expectedManifestHash: payload.expectedManifestHash,
    });
    return {
      summary: validated.summary,
      manifestHash: validated.manifestHash,
    };
  }

  async importDraft(payload = {}) {
    const validated = await validateManifestDraft({
      sourceRoot: this.sourceRoot,
      manifestRelativePath: payload.manifestRelativePath,
      expectedManifestHash: payload.expectedManifestHash,
    });
    const track = this.textbookService.importDraft({
      manifest: validated.manifest,
      manifestRelativePath: validated.manifestRelativePath,
      manifestHash: validated.manifestHash,
    });
    return {
      track,
      summary: validated.summary,
      manifestHash: validated.manifestHash,
    };
  }
}

module.exports = {
  TextbookImportService,
};
