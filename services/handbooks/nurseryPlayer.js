'use strict';

/* global document, window, Audio */
// Serialized into the checked handbook; keep this function self-contained.
function mountNurseryPlayer() {
  let current;
  function stop() {
    if (!current) return;
    const { audio, button, status, step } = current;
    current = null;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    button.setAttribute('aria-pressed', 'false');
    status.textContent = '';
    step?.removeAttribute('data-sequence-current');
  }
  const info = document.querySelector('.meta');
  if (info && !info.hasAttribute('data-lesson')) info.textContent = '30 个核心表达 · 正常 / 慢速日语朗读 · 不记录进度';
  const isSaved = document.body?.dataset.area === 'saved';
  const slug = info?.dataset.lesson || '';
  const items = Array.from(document.querySelectorAll(isSaved ? '[data-saved-entry] [data-clip]' : 'details[data-clip]'));
  const idOf = item => item.dataset.clip.slice(item.dataset.clip.lastIndexOf('/') + 1);
  const entryOf = item => item.closest('.lesson-card-entry, [data-saved-entry]') || item;

  // Which sentences this browser has opened, played or read as a full card. Kept on this
  // device only (no request is sent); a missing or blocked storage just shows no progress.
  const { seenKey, lastKey } = document.body?.dataset || {};
  const ids = items.map(idOf);
  let seen = new Set();
  function readSeen() {
    try {
      const all = JSON.parse(window.localStorage.getItem(seenKey) || '{}');
      return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
    } catch { return {}; }
  }
  const resetSeenBtn = document.createElement('button');
  resetSeenBtn.type = 'button';
  resetSeenBtn.className = 'seen-reset';
  resetSeenBtn.textContent = '重置已看';
  resetSeenBtn.hidden = true;
  if (slug && seenKey) {
    resetSeenBtn.addEventListener('click', () => {
      seen.clear();
      try {
        const all = readSeen();
        delete all[slug];
        window.localStorage.setItem(seenKey, JSON.stringify(all));
        const last = JSON.parse(window.localStorage.getItem(lastKey) || 'null');
        if (last?.slug === slug) window.localStorage.removeItem(lastKey);
      } catch { /* Optional. */ }
      showSeen();
    });
    const summaryNode = info?.querySelector('[data-seen-summary]');
    if (summaryNode) summaryNode.after(resetSeenBtn);
  }
  function showSeen() {
    for (const item of items) entryOf(item).toggleAttribute('data-seen', seen.has(idOf(item)));
    const summary = info?.querySelector('[data-seen-summary]');
    if (!summary) return;
    summary.hidden = !seen.size;
    summary.textContent = seen.size >= items.length ? ' · 全部看过' : ' · 已看 ' + seen.size + ' 句';
    resetSeenBtn.hidden = !seen.size;
  }
  function loadSeen() {
    const stored = readSeen()[slug];
    seen = new Set(Array.isArray(stored) ? stored.filter(id => ids.includes(id)) : []);
    showSeen();
  }
  function markSeen(item) {
    const id = idOf(item);
    if (!slug || !seenKey || !lastKey) return;
    // The catalog offers "接着学" from the last sentence opened, played or read as a card.
    try {
      window.localStorage.setItem(lastKey,
        JSON.stringify({ slug, id, n: items.indexOf(item) + 1, total: items.length, at: Date.now() }));
    } catch { /* Optional, like the progress below. */ }
    if (seen.has(id)) return;
    seen.add(id);
    try {
      const all = readSeen();
      all[slug] = [...new Set([...(Array.isArray(all[slug]) ? all[slug] : []), id])].filter(v => ids.includes(v));
      window.localStorage.setItem(seenKey, JSON.stringify(all));
    } catch { /* Progress is a convenience; reading and listening still work. */ }
    showSeen();
  }
  // On a phone a long lesson intro is shown in two lines until asked for in full.
  const intro = document.querySelector('.product-page-header-description');
  if (slug && intro && intro.scrollHeight > intro.clientHeight + 2) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'intro-toggle';
    more.textContent = '展开简介';
    more.setAttribute('aria-expanded', 'false');
    more.addEventListener('click', () => {
      const open = intro.classList.toggle('is-expanded');
      more.textContent = open ? '收起简介' : '展开简介';
      more.setAttribute('aria-expanded', String(open));
    });
    intro.after(more);
  }

  if (slug && seenKey && items.length) {
    loadSeen();
    for (const item of items) {
      item.addEventListener('toggle', () => { if (item.open) markSeen(item); });
      entryOf(item).querySelector('a[data-lesson-card]')?.addEventListener('click', () => markSeen(item));
    }
    // A full card read in the dialog records itself; pick that up when it changes storage.
    window.addEventListener('storage', e => { if (e.key === seenKey) loadSeen(); });
  }

  // Play every sentence of the lesson or saved list in page order with one audio element, so a phone that
  // allowed the first tap keeps playing the rest. A tap on any single clip stops it.
  if ((slug || isSaved) && items.length > 1) {
    const seqLabel = isSaved ? '整单连播' : '整课连播';
    const shadowKey = 'three-lans-handbook-seq-shadow-v1';
    let shadowPause = false;
    try { shadowPause = window.localStorage.getItem(shadowKey) === '1'; } catch { /* Optional. */ }
    const liveItems = () => items.filter(el => el.isConnected && !el.closest('[hidden]'));
    const bar = document.createElement('div');
    bar.className = 'lesson-sequence';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', seqLabel);
    const title = document.createElement('span');
    title.className = 'lesson-sequence-title';
    title.textContent = seqLabel + ' ' + items.length + ' 句';
    const status = document.createElement('span');
    status.setAttribute('role', 'status');
    bar.append(title);
    for (const [key, label] of [['normal', '正常'], ['slow', '慢速']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = '▶ ' + label;
      button.setAttribute('aria-label', seqLabel + '：' + label);
      button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', () => {
        const playingThis = current?.button === button;
        stop();
        if (playingThis) return;
        const list = liveItems();
        if (!list.length) return;
        const audio = new Audio();
        const run = { audio, button, status, step: null };
        current = run;
        let index = -1;
        let timer = 0;
        function failed() {
          if (current !== run) return;
          stop();
          status.textContent = '暂时不能播放，请再点一次。';
        }
        function playAt(i) {
          if (current !== run) return;
          const activeList = liveItems();
          if (i >= activeList.length) { stop(); status.textContent = '已播完全部 ' + activeList.length + ' 句'; return; }
          index = i;
          const item = activeList[i];
          run.step?.removeAttribute('data-sequence-current');
          run.step = entryOf(item);
          run.step.setAttribute('data-sequence-current', '');
          if (shadowPause && item.tagName === 'DETAILS') item.open = true;
          const box = run.step.getBoundingClientRect();
          if (box.top < 0 || box.bottom > window.innerHeight) run.step.scrollIntoView({ block: 'center' });
          const speaker = run.step.querySelector('.speaker-tag')?.textContent;
          status.textContent = '第 ' + (i + 1) + ' / ' + activeList.length + ' 句' + (speaker ? ' · ' + speaker : '');
          audio.src = item.dataset.clip + '-' + key + '.wav';
          markSeen(item);
          audio.play().catch(failed);
        }
        audio.addEventListener('error', failed);
        audio.addEventListener('ended', () => {
          if (current !== run) return;
          clearTimeout(timer);
          const delay = shadowPause ? 1800 : 700;
          if (shadowPause) status.textContent = '跟读停顿… 第 ' + (index + 1) + ' / ' + liveItems().length + ' 句';
          timer = setTimeout(() => playAt(index + 1), delay);
        });
        button.setAttribute('aria-pressed', 'true');
        // The first play starts inside the tap handler.
        playAt(0);
      });
      bar.append(button);
    }
    const shadowBtn = document.createElement('button');
    shadowBtn.type = 'button';
    shadowBtn.className = 'is-shadow-toggle';
    shadowBtn.textContent = '⇄ 跟读停顿';
    shadowBtn.setAttribute('aria-label', '跟读停顿：每句播完停顿 1.8 秒并展开当前句');
    shadowBtn.setAttribute('aria-pressed', String(shadowPause));
    shadowBtn.addEventListener('click', () => {
      shadowPause = !shadowPause;
      shadowBtn.setAttribute('aria-pressed', String(shadowPause));
      try { window.localStorage.setItem(shadowKey, shadowPause ? '1' : '0'); } catch { /* Optional. */ }
      if (!current) status.textContent = shadowPause ? '已开跟读停顿（1.8秒）' : '';
    });
    bar.append(shadowBtn);
    bar.append(status);
    if (isSaved) {
      const anchor = document.querySelector('.product-page-header');
      if (anchor) anchor.after(bar);
      document.addEventListener('handbook:saved-changed', () => {
        if (current?.step && !current.step.isConnected) stop();
        const remaining = liveItems().length;
        title.textContent = seqLabel + ' ' + remaining + ' 句';
        bar.hidden = remaining < 2;
      });
    } else {
      (document.querySelector('.lesson-facts') || info).after(bar);
      document.addEventListener('handbook:topic-filtered', e => {
        stop();
        const visible = liveItems().length;
        const filtered = Boolean(e.detail?.topicId);
        title.textContent = (filtered ? '本节连播 ' : seqLabel + ' ') + visible + ' 句';
        bar.hidden = visible < 2;
      });
    }
  }

  // Turn the topic bar into a filter so learners can focus on one section (and play just that section).
  const topicNav = slug ? document.querySelector('nav.topic-links[aria-label="按主题跳转"]') : null;
  const topicSections = Array.from(document.querySelectorAll('section.lesson-group[id]'));
  if (topicNav && topicSections.length > 1) {
    const links = Array.from(topicNav.querySelectorAll('a[href^="#"]'));
    let activeTopicId = '';
    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = 'topic-filter-all';
    allBtn.textContent = '全部主题';
    allBtn.setAttribute('aria-pressed', 'true');
    const applyTopicFilter = nextId => {
      activeTopicId = activeTopicId === nextId ? '' : nextId;
      for (const sec of topicSections) sec.hidden = Boolean(activeTopicId && sec.id !== activeTopicId);
      allBtn.setAttribute('aria-pressed', String(!activeTopicId));
      for (const link of links) {
        const id = link.getAttribute('href').slice(1);
        const on = activeTopicId === id;
        link.classList.toggle('is-active-topic', on);
        link.setAttribute('aria-pressed', String(on));
      }
      document.dispatchEvent(new window.CustomEvent('handbook:topic-filtered', { detail: { topicId: activeTopicId } }));
    };
    allBtn.addEventListener('click', () => applyTopicFilter(''));
    topicNav.prepend(allBtn);
    for (const link of links) {
      link.setAttribute('role', 'button');
      link.setAttribute('aria-pressed', 'false');
      link.addEventListener('click', event => {
        event.preventDefault();
        applyTopicFilter(link.getAttribute('href').slice(1));
      });
    }
  }

  for (const card of document.querySelectorAll('details[data-clip], details[id^="nursery-core-"], [data-saved-entry] [data-clip]')) {
    const english = card.querySelector('.lesson-en');
    const reading = english || card.querySelector('.read');
    if (!reading) continue;
    const group = document.createElement('div');
    group.className = 'nursery-audio';
    const status = document.createElement('span');
    status.setAttribute('role', 'status');
    const tracks = [['normal', '▶ 正常', '正常 1.0×'], ['slow', '▶ 慢速', '慢速 0.8×']];
    if (english) tracks.push(['en', '▶ 英语', '英语']);
    for (const [key, label, ariaLabel] of tracks) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.setAttribute('aria-label', '朗读：' + ariaLabel);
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
        if (card.dataset.clip) markSeen(card);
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
