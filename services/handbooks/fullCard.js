'use strict';

const { createHash } = require('node:crypto');

const text = value => value.replace(/[&<>]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch])
  .replace(/[\r\n]+/g, ' ').replace(/([\\`*_[\]()~|#])/g, '\\$1');
function project({ data, digest }, unit) {
  const c = unit.fullCard;
  const audio = {};
  const examples = c.examples.map(({ id, zh }, index) => {
    const u = data.units.find(v => v.id === id);
    const buttons = ['normal', 'slow'].map((speed, i) => {
      const key = id + '-' + speed;
      audio[key] = '/handbook/nursery/lessons/' + data.slug + '/audio/' + digest + '/' + key + '.wav';
      return '<button type="button" class="audio-btn" data-src="' + key + '" aria-label="例句' + (index + 1) + (i ? '慢速' : '正常') + '朗读">' + (i ? '慢速' : '正常') + '</button>';
    });
    return '- **例句' + (index + 1) + '**: ' + text(u.ja) + ' <span class="lesson-card-audio">' + buttons.join(' ') + '</span>' +
      '\n  - <span class="lesson-card-kana">' + text(u.reading) + '</span>\n  - ' + text(zh);
  });
  return { title: c.title, lessonTitle: data.title, digest, audio, markdown: [
    '# ' + text(c.title), '## 1. 语法概述（中文）',
    '- **语法点**: ' + text(c.point), '- **核心结构**: ' + text(c.structure), '- **使用场景**: ' + text(c.scene), '- **注意事项**: ' + text(c.usage),
    '## 2. 日本語:', ...examples, '## 3. 常见误用（中文）', ...c.mistakes.map(s => '- ' + text(s)),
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
    function receive(e) {
      if (e.origin === window.location.origin && e.source === frame.contentWindow && e.data === 'handbook:close-card') overlay.close();
    }
    overlay.addEventListener('close', () => {
      window.removeEventListener('message', receive);
      overlay.remove();
      link.focus({ preventScroll: true });
    }, { once: true });
    window.addEventListener('message', receive);
    overlay.showModal();
  });
}
const script = '(' + mountFullCard.toString() + ')();';
const hash = createHash('sha256').update(script).digest('base64');
module.exports = { project, script, hash };
