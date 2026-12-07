'use strict';

const { createHash } = require('node:crypto');

/* global document, window */
// Serialized into the catalog page; keep it self-contained. It only reads this browser's own
// record of seen sentences and of the last sentence read (written by the lesson page and the
// full card) and sends nothing.
function mountCatalogProgress() {
  const read = key => {
    try { return JSON.parse(window.localStorage.getItem(key) || 'null'); } catch { return null; }
  };
  const cards = Array.from(document.querySelectorAll('a[data-course]'));
  const life = document.body?.dataset?.handbook === 'life';
  const all = read(life ? 'three-lans-life-seen-v1' : 'three-lans-nursery-seen-v1');
  if (all && typeof all === 'object' && !Array.isArray(all)) {
    for (const card of cards) {
      const total = Number(card.dataset.total);
      const list = all[card.dataset.course];
      const seen = Math.min(Array.isArray(list) ? new Set(list).size : 0, total);
      const row = card.querySelector('[data-course-progress]');
      if (!row || !seen || !total) continue;
      row.querySelector('progress').value = seen;
      row.querySelector('[data-course-seen]').textContent = seen === total ? '已看完' : '已看 ' + seen + ' / ' + total + ' 句';
      row.hidden = false;
    }
  }
  // "接着学": back to the lesson and sentence this browser read last, if that lesson is still listed.
  const last = read(life ? 'three-lans-life-last-v1' : 'three-lans-nursery-last-v1');
  const box = document.querySelector('[data-resume]');
  if (!box || !last || typeof last.slug !== 'string' || typeof last.id !== 'string' || !/^[a-z0-9-]{1,80}$/.test(last.id)) return;
  const card = cards.find(c => c.dataset.course === last.slug);
  if (!card) return;
  const group = card.closest('[data-group-short]')?.dataset.groupShort;
  const sequence = card.querySelector('.course-sequence')?.textContent || '';
  const place = [group ? group + ' · ' + sequence : sequence];
  if (Number.isInteger(last.n) && last.n > 0) place.push('第 ' + last.n + ' 句');
  box.querySelector('[data-resume-title]').textContent = card.querySelector('.course-title')?.textContent || '';
  box.querySelector('[data-resume-place]').textContent = place.join(' · ');
  box.href = card.getAttribute('href') + '#card-' + last.id;
  box.hidden = false;
}

const script = '(' + mountCatalogProgress.toString() + ')();';
const progressHash = createHash('sha256').update(script).digest('base64');
const withProgress = html => html.replace('</main>', () => '<script>' + script + '</script></main>');
module.exports = { progressHash, withProgress };
