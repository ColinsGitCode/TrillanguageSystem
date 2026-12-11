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
  if (box && last && typeof last.slug === 'string' && typeof last.id === 'string' && /^[a-z0-9-]{1,80}$/.test(last.id)) {
    const card = cards.find(c => c.dataset.course === last.slug);
    if (card) {
      const group = card.closest('[data-group-short]')?.dataset.groupShort;
      const sequence = card.querySelector('.course-sequence')?.textContent || '';
      const place = [group ? group + ' · ' + sequence : sequence];
      if (Number.isInteger(last.n) && last.n > 0) place.push('第 ' + last.n + ' 句');
      box.querySelector('[data-resume-title]').textContent = card.querySelector('.course-title')?.textContent || '';
      box.querySelector('[data-resume-place]').textContent = place.join(' · ');
      box.href = card.getAttribute('href') + '#card-' + last.id;
      box.hidden = false;
    }
  }

  // Local zero-network cross-lesson search over the embedded catalog index.
  function mountLocalSearch() {
    const searchBox = document.querySelector('[data-catalog-search-box]');
    const input = searchBox?.querySelector('input[type="search"]');
    const clearBtn = searchBox?.querySelector('[data-catalog-search-clear]');
    const status = searchBox?.querySelector('[role="status"]');
    const panel = document.querySelector('[data-catalog-search-results]');
    const raw = document.getElementById('catalog-search-index')?.textContent;
    if (!searchBox || !input || !panel || !raw) return;
    let index;
    try { index = JSON.parse(raw); } catch { return; }
    if (!Array.isArray(index)) return;
    const prepared = index.map(item => ({
      item,
      hay: [item.ct, item.s, item.tp, item.c, item.j, item.r, item.e, item.n, item.ft].join('\n').toLowerCase(),
    }));
    let timer = 0;

    function reset() {
      clearTimeout(timer);
      panel.hidden = true;
      panel.replaceChildren();
      if (status) status.textContent = '';
      if (clearBtn) clearBtn.hidden = true;
    }

    function run(q) {
      const tokens = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
      const hits = [];
      let total = 0;
      for (const entry of prepared) {
        if (!tokens.every(t => entry.hay.includes(t))) continue;
        total += 1;
        if (hits.length < 30) hits.push(entry.item);
      }
      panel.replaceChildren();
      if (!hits.length) {
        const p = document.createElement('p');
        p.className = 'surface handbook-empty';
        p.textContent = '没有找到与「' + q + '」相关的表达，换个关键词试试。';
        panel.append(p);
        panel.hidden = false;
        if (status) status.textContent = '0 条结果';
        return;
      }
      const head = document.createElement('div');
      head.className = 'catalog-search-head';
      const h2 = document.createElement('h2');
      h2.textContent = '搜索结果（' + total + ' 条' + (total > hits.length ? '，显示前 ' + hits.length + ' 条' : '') + '）';
      head.append(h2);
      panel.append(head);
      const list = document.createElement('div');
      list.className = 'catalog-search-list';
      for (const item of hits) {
        const hit = document.createElement('article');
        hit.className = 'catalog-search-hit surface';
        const top = document.createElement('div');
        top.className = 'saved-entry-head';
        const meta = document.createElement('div');
        meta.className = 'saved-entry-meta';
        const small = document.createElement('small');
        small.textContent = item.ct + (item.tp ? ' · ' + item.tp : '');
        meta.append(small);
        top.append(meta);
        if (item.k) {
          const open = document.createElement('a');
          open.className = 'lesson-card-open';
          open.href = item.k;
          open.setAttribute('aria-label', '打开学习卡：' + item.c);
          open.textContent = '学习卡 ›';
          top.append(open);
        }
        hit.append(top);
        const cueP = document.createElement('p');
        cueP.className = 'saved-entry-cue';
        const cueLink = document.createElement('a');
        cueLink.href = item.u;
        cueLink.textContent = item.c;
        cueP.append(cueLink);
        hit.append(cueP);
        if (item.j) {
          const jaP = document.createElement('p');
          jaP.className = 'ja';
          jaP.lang = 'ja';
          jaP.textContent = item.j;
          hit.append(jaP);
        }
        if (item.e) {
          const enP = document.createElement('p');
          enP.className = 'lesson-en';
          enP.lang = 'en';
          enP.textContent = item.e;
          hit.append(enP);
        }
        list.append(hit);
      }
      panel.append(list);
      panel.hidden = false;
      if (status) status.textContent = '找到 ' + total + ' 条';
    }

    input.addEventListener('input', () => {
      const q = input.value.trim();
      if (clearBtn) clearBtn.hidden = !q;
      clearTimeout(timer);
      if (!q) { reset(); return; }
      timer = window.setTimeout(() => run(q), 120);
    });
    input.addEventListener('keydown', event => {
      if (event.key === 'Escape' && input.value) {
        event.preventDefault();
        input.value = '';
        reset();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        const q = input.value.trim();
        clearTimeout(timer);
        if (q) run(q);
      }
    });
    clearBtn?.addEventListener('click', () => {
      input.value = '';
      reset();
      input.focus();
    });
  }
  mountLocalSearch();
}

const script = '(' + mountCatalogProgress.toString() + ')();';
const progressHash = createHash('sha256').update(script).digest('base64');
const withProgress = html => html.replace('</main>', () => '<script>' + script + '</script></main>');
module.exports = { progressHash, withProgress };
