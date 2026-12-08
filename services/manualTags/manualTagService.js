'use strict';

const manualTags = require('../storage/db/manualTags');
const { bindRepository } = require('../storage/repositoryBinding');

const CATEGORIES = new Set(['priority', 'status', 'skill', 'topic', 'custom']);
const COLORS = new Set(['gray', 'blue', 'cyan', 'green', 'yellow', 'orange', 'red', 'purple']);
const TARGET_KINDS = new Set(manualTags.TARGET_KINDS);

function manualTagError(code, message, status = 400, details = undefined) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  if (details) error.details = details;
  return error;
}

function normalizeName(value) {
  return String(value || '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/gu, ' ')
    .toLocaleLowerCase('zh-CN');
}

function parsePositiveInteger(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw manualTagError('MANUAL_TAG_INVALID_INPUT', `${field} must be a positive integer`);
  }
  return parsed;
}

function createManualTagStore({ dbService }) {
  return bindRepository(dbService, {
    reads: {
      describeTarget: manualTags.describeTarget,
      getDefinition: manualTags.getDefinition,
      listAssigned: manualTags.listAssigned,
      listDefinitions: manualTags.listDefinitions,
      listTargets: manualTags.listTargets,
      targetExists: manualTags.targetExists,
    },
    writes: {
      archiveDefinition: manualTags.archiveDefinition,
      createDefinition: manualTags.createDefinition,
      replaceAssignments: manualTags.replaceAssignments,
      updateDefinition: manualTags.updateDefinition,
    },
  });
}

class ManualTagService {
  constructor({ dbService, store = createManualTagStore({ dbService }) }) {
    this.store = store;
  }

  validateTarget(targetKind, targetId) {
    if (!TARGET_KINDS.has(targetKind)) {
      throw manualTagError('MANUAL_TAG_TARGET_KIND_INVALID', 'Unsupported tag target kind');
    }
    const id = parsePositiveInteger(targetId, 'targetId');
    if (!this.store.targetExists(targetKind, id)) {
      throw manualTagError('MANUAL_TAG_TARGET_NOT_FOUND', 'Tag target not found', 404);
    }
    return { targetKind, targetId: id };
  }

  validateDefinition(input = {}) {
    const name = String(input.name || '').normalize('NFKC').trim().replace(/\s+/gu, ' ');
    const normalizedName = normalizeName(name);
    const category = String(input.category || 'custom');
    const color = String(input.color || 'gray');
    if (!name || Array.from(name).length > 40) {
      throw manualTagError('MANUAL_TAG_NAME_INVALID', 'Tag name must contain 1 to 40 characters');
    }
    if (!CATEGORIES.has(category)) {
      throw manualTagError('MANUAL_TAG_CATEGORY_INVALID', 'Unsupported tag category');
    }
    if (!COLORS.has(color)) {
      throw manualTagError('MANUAL_TAG_COLOR_INVALID', 'Unsupported tag color');
    }
    return { name, normalizedName, category, color };
  }

  list({ targetKind, targetId, includeArchived = false } = {}) {
    const tags = this.store.listDefinitions({ includeArchived });
    if (targetKind === undefined && targetId === undefined) return { tags, assignedTagIds: [] };
    const target = this.validateTarget(String(targetKind || ''), targetId);
    const assigned = this.store.listAssigned(target.targetKind, target.targetId);
    return { tags, assignedTagIds: assigned.map((tag) => tag.id) };
  }

  create(input = {}) {
    const definition = this.validateDefinition(input);
    try {
      return this.store.createDefinition(definition);
    } catch (error) {
      if (String(error.code || '').startsWith('SQLITE_CONSTRAINT')) {
        throw manualTagError('MANUAL_TAG_NAME_CONFLICT', 'A tag with this name already exists', 409);
      }
      throw error;
    }
  }

  update(idValue, input = {}) {
    const id = parsePositiveInteger(idValue, 'tagId');
    const expectedVersion = parsePositiveInteger(input.expectedVersion, 'expectedVersion');
    const current = this.store.getDefinition(id);
    if (!current || current.status !== 'active') {
      throw manualTagError('MANUAL_TAG_NOT_FOUND', 'Tag not found', 404);
    }
    const definition = this.validateDefinition({
      name: input.name ?? current.name,
      category: input.category ?? current.category,
      color: input.color ?? current.color,
    });
    try {
      const updated = this.store.updateDefinition(id, expectedVersion, definition);
      if (!updated) {
        throw manualTagError('MANUAL_TAG_VERSION_CONFLICT', 'Tag was updated elsewhere', 409, {
          current: this.store.getDefinition(id),
        });
      }
      return updated;
    } catch (error) {
      if (error.code === 'MANUAL_TAG_VERSION_CONFLICT') throw error;
      if (String(error.code || '').startsWith('SQLITE_CONSTRAINT')) {
        throw manualTagError('MANUAL_TAG_NAME_CONFLICT', 'A tag with this name already exists', 409);
      }
      throw error;
    }
  }

  archive(idValue, input = {}) {
    const id = parsePositiveInteger(idValue, 'tagId');
    const expectedVersion = parsePositiveInteger(input.expectedVersion, 'expectedVersion');
    const current = this.store.getDefinition(id);
    if (!current || current.status !== 'active') {
      throw manualTagError('MANUAL_TAG_NOT_FOUND', 'Tag not found', 404);
    }
    const archived = this.store.archiveDefinition(id, expectedVersion);
    if (!archived) {
      throw manualTagError('MANUAL_TAG_VERSION_CONFLICT', 'Tag was updated elsewhere', 409, {
        current: this.store.getDefinition(id),
      });
    }
    return archived;
  }

  replaceAssignments(input = {}) {
    const target = this.validateTarget(String(input.targetKind || ''), input.targetId);
    const tagIds = [...new Set((Array.isArray(input.tagIds) ? input.tagIds : [])
      .map((id) => Number(id))
      .filter((id) => Number.isInteger(id) && id > 0))];
    if (tagIds.length > 20) {
      throw manualTagError('MANUAL_TAG_ASSIGNMENT_LIMIT', 'A page can have at most 20 tags');
    }
    const definitions = tagIds.map((id) => this.store.getDefinition(id));
    if (definitions.some((tag) => !tag || tag.status !== 'active')) {
      throw manualTagError('MANUAL_TAG_NOT_FOUND', 'One or more tags are unavailable', 404);
    }
    const assigned = this.store.replaceAssignments(
      target.targetKind, target.targetId, tagIds
    );
    return { ...target, tags: assigned };
  }

  listTargets(tagIdValue, options = {}) {
    const tagId = parsePositiveInteger(tagIdValue, 'tagId');
    const tag = this.store.getDefinition(tagId);
    if (!tag) throw manualTagError('MANUAL_TAG_NOT_FOUND', 'Tag not found', 404);
    const targetKind = options.targetKind ? String(options.targetKind) : null;
    if (targetKind && !TARGET_KINDS.has(targetKind)) {
      throw manualTagError('MANUAL_TAG_TARGET_KIND_INVALID', 'Unsupported tag target kind');
    }
    const limit = Math.min(200, Math.max(1, Number(options.limit) || 100));
    const offset = Math.max(0, Number(options.offset) || 0);
    const targets = this.store.listTargets(tagId, { targetKind, limit, offset })
      .map((target) => ({ ...target, ...this.store.describeTarget(target.targetKind, target.targetId) }));
    return { tag, targets, limit, offset };
  }
}

module.exports = { ManualTagService, createManualTagStore, manualTagError, normalizeName };
