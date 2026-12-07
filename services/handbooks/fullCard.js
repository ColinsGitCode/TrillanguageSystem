'use strict';

const { createHash } = require('node:crypto');

const { forSlug } = require('./collections');

const text = value => value.replace(/[&<>]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch])
  .replace(/[\r\n]+/g, ' ').replace(/([\\`*_[\]()~|#])/g, '\\$1');
// `place` is the lesson's group and number in the catalog, or null when the catalog cannot be read.
function project({ data, digest }, unit, place = null, mark = null) {
  const c = unit.fullCard;
  const cards = data.units.filter(u => u.fullCard);
  const index = cards.indexOf(unit);
  const near = u => (u ? { id: u.id, title: u.fullCard.title } : null);
  const audio = {};
  for (const { id } of c.examples) for (const speed of ['normal', 'slow']) {
    audio[id + '-' + speed] = forSlug(data.slug).home + '/' + data.slug + '/audio/' + digest + '/' + id + '-' + speed + '.wav';
  }
  // The first example is the sentence itself. The reader shows it at the top of the card ("lead"),
  // so the Markdown lists only the further examples.
  const lead = { ja: unit.ja, reading: unit.reading, zh: c.examples[0].zh, normal: unit.id + '-normal', slow: unit.id + '-slow' };
  const examples = c.examples.slice(1).map(({ id, zh }, index) => {
    const u = data.units.find(v => v.id === id);
    const buttons = ['normal', 'slow'].map((speed, i) => {
      const key = id + '-' + speed;
      return '<button type="button" class="audio-btn" data-src="' + key + '" aria-label="例句' + (index + 1) + (i ? '慢速' : '正常') + '朗读">' + (i ? '慢速' : '正常') + '</button>';
    });
    return '- **例句' + (index + 1) + '**: ' + text(u.ja) + ' <span class="lesson-card-audio">' + buttons.join(' ') + '</span>' +
      '\n  - <span class="lesson-card-kana">' + text(u.reading) + '</span>\n  - <span class="lesson-card-zh">' + text(zh) + '</span>';
  });
  return { title: c.title, lessonTitle: data.title, slug: data.slug, lessonLabel: place?.label || null, speaker: unit.speaker || null,
    position: index + 1, total: cards.length, prev: near(cards[index - 1]), next: near(cards[index + 1]), digest, audio, lead,
    ...(mark ? { mark } : {}), markdown: [
    '# ' + text(c.title), '## 1. 要点（中文）',
    '- **语法点**: ' + text(c.point), '- **核心结构**: ' + text(c.structure), '- **使用场景**: ' + text(c.scene), '- **怎么用**: ' + text(c.usage),
    ...(examples.length ? ['## 2. 更多例句', ...examples] : []), '## 3. 常见误用（中文）', ...c.mistakes.map(s => '- ' + text(s)),
  ].join('\n') };
}

// Trusted inline bootstrap on owner lessons only. The iframe runs the regular React Router application.
function mountFullCard() {
  /* global window, document */
  document.addEventListener('click', event => {
    const link = event.target.closest?.('a[data-lesson-card]');
    if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const overlay = document.createElement('dialog');
    if (typeof overlay.showModal !== 'function') return;
    event.preventDefault();
    document.dispatchEvent(new Event('handbook:open-card'));
    const frame = document.createElement('iframe');
    overlay.className = 'lesson-card-overlay';
    overlay.setAttribute('aria-label', '完整学习卡');
    frame.title = '完整学习卡';
    frame.src = link.href;
    overlay.append(frame);
    document.body.append(overlay);
    // The reader may page to other cards of this lesson; closing returns to the last one read.
    let lastId = null;
    function receive(e) {
      if (e.origin !== window.location.origin || e.source !== frame.contentWindow) return;
      if (e.data?.type === 'handbook:mark-changed' && typeof e.data.id === 'string') {
        const btn = document.getElementById('card-' + e.data.id)?.querySelector('button[data-mark-url]');
        if (btn) {
          const tok = typeof e.data.token === 'string' ? e.data.token : '';
          btn.dataset.markToken = tok;
          btn.setAttribute('aria-pressed', String(Boolean(tok)));
          btn.textContent = tok ? '已标记 · 取消' : '还想练';
        }
        return;
      }
      if (e.data?.type !== 'handbook:close-card') return;
      lastId = typeof e.data.id === 'string' ? e.data.id : null;
      overlay.close();
    }
    overlay.addEventListener('close', () => {
      window.removeEventListener('message', receive);
      overlay.remove();
      const entry = lastId && document.getElementById('card-' + lastId);
      const target = entry?.querySelector('a[data-lesson-card]') || link;
      if (target !== link) target.scrollIntoView({ block: 'center' });
      target.focus({ preventScroll: true });
    }, { once: true });
    window.addEventListener('message', receive);
    overlay.showModal();
  });
}
const script = '(' + mountFullCard.toString() + ')();';
const hash = createHash('sha256').update(script).digest('base64');
module.exports = { project, script, hash };
