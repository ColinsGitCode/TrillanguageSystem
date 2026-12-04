'use strict';

const { createHash } = require('node:crypto');

/* global document, window */
// Serialized into the catalog page; keep it self-contained. It only reads this browser's own
// record of seen sentences (written by the lesson page and the full card) and sends nothing.
function mountCatalogProgress() {
  let all = {};
  try {
    const stored = JSON.parse(window.localStorage.getItem('three-lans-nursery-seen-v1') || '{}');
    if (stored && typeof stored === 'object' && !Array.isArray(stored)) all = stored;
  } catch { return; }
  for (const card of document.querySelectorAll('a[data-course]')) {
    const total = Number(card.dataset.total);
    const list = all[card.dataset.course];
    const seen = Math.min(Array.isArray(list) ? new Set(list).size : 0, total);
    const row = card.querySelector('[data-course-progress]');
    if (!row || !seen || !total) continue;
    row.querySelector('progress').value = seen;
    row.querySelector('[data-course-seen]').textContent = seen === total ? '本机已看完 ' + total + ' 句' : '本机已看 ' + seen + ' / ' + total + ' 句';
    row.hidden = false;
  }
}

const script = '(' + mountCatalogProgress.toString() + ')();';
const progressHash = createHash('sha256').update(script).digest('base64');
const withProgress = html => html.replace('</main>', () => '<script>' + script + '</script></main>');
module.exports = { progressHash, withProgress };
