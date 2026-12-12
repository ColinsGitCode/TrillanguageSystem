'use strict';

function createDeleteCardUseCase(ports) {
  const required = [
    'getGenerationById',
    'deleteGenerationWithLearningState',
    'deleteRecordFiles',
  ];
  for (const name of required) {
    if (typeof ports[name] !== 'function') throw new TypeError(`delete card port ${name} is required`);
  }

  return function deleteCard(recordId) {
    const record = ports.getGenerationById(recordId);
    if (!record) return null;
    const exactPaths = [record.md_file_path, record.html_file_path, record.meta_file_path].filter(Boolean);
    for (const audio of record.audioFiles || []) {
      if (audio.file_path) exactPaths.push(audio.file_path);
    }

    // Database state is authoritative. Preserve learning history before any
    // best-effort filesystem cleanup can fail.
    const database = ports.deleteGenerationWithLearningState(recordId);
    let deletedPaths = [];
    const cleanupErrors = [];
    try {
      deletedPaths = ports.deleteRecordFiles(record.folder_name, record.base_filename, exactPaths,
        (filePath, error) => cleanupErrors.push({ filePath, message: error.message }));
    } catch (error) {
      cleanupErrors.push({ filePath: null, message: error.message });
      ports.log?.warn?.({ err: error, recordId }, 'card file cleanup failed');
    }

    return {
      recordId,
      database,
      deletedFiles: deletedPaths.length,
      deletedPaths,
      cleanupErrors,
    };
  };
}

module.exports = { createDeleteCardUseCase };
