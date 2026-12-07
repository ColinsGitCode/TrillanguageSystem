'use strict';

const { createHash } = require('node:crypto');

/* global document, window */
function mountMarks() {
  function revealTarget() {
    const el = document.getElementById(window.location.hash.slice(1));
    if (el?.tagName === 'DETAILS') el.open = true;
  }
  revealTarget();
  window.addEventListener('hashchange', revealTarget);
  window.addEventListener('pageshow', e => { if (e.persisted) window.location.reload(); });
  for (const btn of document.querySelectorAll('button[data-mark-url]')) {
    btn.disabled = false;
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      const token = btn.dataset.markToken;
      const status = btn.parentElement.querySelector('[role=status]');
      btn.disabled = true;
      status.textContent = '正在保存…';
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const headers = { 'X-Nursery-Action': 'practice-mark' };
        if (token) headers['If-Match'] = '"' + token + '"';
        const res = await fetch(btn.dataset.markUrl, {
          method: token ? 'DELETE' : 'PUT', headers, credentials: 'same-origin', signal: controller.signal,
        });
        if (res.status === 412) {
          status.textContent = '标记已在另一台设备更改，请刷新。';
          return;
        }
        if (!res.ok) throw new Error();
        const result = await res.json();
        if (!result.success) throw new Error();
        btn.dataset.markToken = result.mark?.token || '';
        btn.setAttribute('aria-pressed', String(Boolean(result.mark)));
        btn.textContent = result.mark ? '已标记 · 取消' : '还想练';
        status.textContent = result.mark ? '已加入清单' : '已从清单移除';
        const entry = btn.closest('[data-saved-entry]');
        if (entry && !result.mark) {
          const next = entry.nextElementSibling?.querySelector('button[data-mark-url]') || entry.previousElementSibling?.querySelector('button[data-mark-url]');
          entry.remove();
          const n = document.querySelectorAll('[data-saved-entry]').length;
          document.querySelector('[data-saved-count]').textContent = String(n);
          document.querySelector('[data-empty]').hidden = n !== 0;
          document.dispatchEvent(new Event('handbook:saved-changed'));
          (next || document.querySelector('[data-return]')).focus();
        }
      } catch {
        status.textContent = '没有收到保存确认，请刷新核对或重试。';
      } finally {
        clearTimeout(timer);
        btn.disabled = false;
      }
    });
  }
}

const source = '(' + mountMarks.toString() + ')();';
const markHash = createHash('sha256').update(source).digest('base64');
const withMarks = html => html.replace('</main>', () => '<script>' + source + '</script></main>');
module.exports = { markHash, withMarks };
