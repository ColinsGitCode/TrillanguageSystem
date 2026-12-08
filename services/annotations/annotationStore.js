'use strict';

const annotations = require('../storage/db/annotations');
const { bindRepository } = require('../storage/repositoryBinding');

// Data access for card_annotations and their migration audit events.
function createAnnotationStore({ dbService }) {
  return bindRepository(dbService, {
    reads: {
      getById: annotations.getById,
      listByTarget: annotations.listByTarget,
      listMigrationEvents: annotations.listMigrationEvents,
      resolveTarget: annotations.resolveTarget,
    },
    writes: {
      appendMigrationEvent: annotations.appendMigrationEvent,
      insert: annotations.insert,
      softDelete: annotations.softDelete,
      update: annotations.update,
    },
  });
}

module.exports = { createAnnotationStore };
