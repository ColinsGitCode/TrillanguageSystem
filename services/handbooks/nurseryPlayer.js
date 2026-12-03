'use strict';

/* global document, window, Audio */
// Serialized into the checked handbook; keep this function self-contained.
function mountNurseryPlayer() {
  let current;
  function stop() {
    if (!current) return;
    const { audio, button, status } = current;
    current = null;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    button.setAttribute('aria-pressed', 'false');
    status.textContent = '';
  }
  const info = document.querySelector('.meta');
  if (info && !info.hasAttribute('data-lesson')) info.textContent = '30 个核心表达 · 正常 / 慢速日语朗读 · 不记录进度';
  for (const card of document.querySelectorAll('details[data-clip], details[id^="nursery-core-"]')) {
    const reading = card.querySelector('.read');
    if (!reading) continue;
    const group = document.createElement('div');
    group.className = 'nursery-audio';
    const status = document.createElement('span');
    status.setAttribute('role', 'status');
    for (const [key, label] of [['normal', '正常 1.0×'], ['slow', '慢速 0.8×']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.setAttribute('aria-label', '朗读：' + label);
      button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', () => {
        const playingThis = current?.button === button;
        stop();
        if (playingThis) return;
        const audio = new Audio();
        current = { audio, button, status, card };
        function failed() {
          if (current?.audio !== audio) return;
          stop();
          status.textContent = '暂时不能播放，请再点一次。';
        }
        audio.addEventListener('error', failed, { once: true });
        audio.addEventListener('playing', () => {
          if (current?.audio === audio) status.textContent = '正在朗读';
        });
        audio.addEventListener('ended', () => { if (current?.audio === audio) stop(); });
        const prefix = card.dataset.clip || (window.location.pathname.replace(/\/$/, '') + '/audio/v1/' + card.id.slice(-3));
        audio.src = prefix + '-' + key + '.wav';
        status.textContent = '正在加载';
        button.setAttribute('aria-pressed', 'true');
        // Start within the tap handler, not after fetching or decoding a blob.
        audio.play().catch(failed);
      });
      group.append(button);
    }
    group.append(status);
    reading.after(group);
    card.addEventListener('toggle', () => { if (!card.open && current?.card === card) stop(); });
  }
  document.addEventListener('handbook:open-card', stop);
  window.addEventListener('pagehide', stop);
}

module.exports = { mountNurseryPlayer };
