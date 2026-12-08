'use strict';

// SQL for reading Study Items. Their lifecycle rules stay in services/learning.

function getStudyItem(db, studyItemId) {
  return db.prepare('SELECT * FROM study_items WHERE id = ?').get(studyItemId);
}

module.exports = {
  getStudyItem,
};
