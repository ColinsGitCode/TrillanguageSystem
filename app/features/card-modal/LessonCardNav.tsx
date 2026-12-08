import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Bookmark, ChevronLeft, ChevronRight, Play, Repeat } from 'lucide-react';
import type { CardSelection } from '../../lib/cards/types';

// Course (lesson) cards inside the card reader: the title split for narrow
// screens, the pager between one lesson's cards, and the lead sentence block.

type LessonSource = NonNullable<CardSelection['lessonSource']>;

/** "熱が出ました：发烧了" → ["熱が出ました", "发烧了"], so a phone can put the Chinese on its own line. */
export function splitLessonTitle(title: string): [string, string] {
  const at = title.indexOf('：');
  return at > 0 ? [title.slice(0, at), title.slice(at + 1)] : [title, ''];
}

const lessonCardHref = (slug: string, id: string, fromSaved = false) => (
  '/lesson-card/' + encodeURIComponent(slug) + '/' + encodeURIComponent(id) + (fromSaved ? '?from=saved' : '')
);

export type LessonCardShortcuts = {
  playNormal: () => void;
  playSlow: () => void;
  playEnglish: () => void;
  toggleReadings: () => void;
  cycleMask: () => void;
  toggleShadowLoop: () => void;
  toggleMark?: () => void;
};

/**
 * Paging through one lesson's (or saved list's) cards: a bar below the scrolling card with a thin
 * progress line, arrow keys + desktop learning shortcuts, and touch swipe navigation on phones.
 */
export function LessonCardPager({
  lesson,
  scrollRoot,
  shortcuts,
}: {
  lesson: LessonSource;
  scrollRoot: HTMLDivElement | null;
  shortcuts?: LessonCardShortcuts;
}) {
  const navigate = useNavigate();
  const slug = lesson.slug || '';
  const fromSaved = Boolean(lesson.fromSaved);
  const prevTarget = lesson.prev ? lessonCardHref(lesson.prev.slug || slug, lesson.prev.id, fromSaved) : undefined;
  const nextTarget = lesson.next ? lessonCardHref(lesson.next.slug || slug, lesson.next.id, fromSaved) : undefined;
  const shortcutsRef = useRef(shortcuts);
  shortcutsRef.current = shortcuts;

  useEffect(() => {
    if (!slug) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="tablist"], [role="menu"], [role="slider"], [role="toolbar"], .card-selection-toolbar, .note-exit-confirm')) return;
      if (window.getSelection()?.isCollapsed === false) return;
      if (!event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        const to = event.key === 'ArrowLeft' ? prevTarget : nextTarget;
        if (!to) return;
        event.preventDefault();
        navigate(to, { replace: true });
        return;
      }
      const actions = shortcutsRef.current;
      if (!actions || event.repeat) return;
      // Avoid hijacking Space when focus is already on a button or link.
      if (event.key === ' ' && !event.shiftKey) {
        if (target?.closest('button, a')) return;
        event.preventDefault();
        actions.playNormal();
        return;
      }
      if (event.shiftKey) return;
      const key = event.key.toLowerCase();
      if (key === 's') { event.preventDefault(); actions.playSlow(); }
      else if (key === 'e') { event.preventDefault(); actions.playEnglish(); }
      else if (key === 'r') { event.preventDefault(); actions.toggleReadings(); }
      else if (key === 'h') { event.preventDefault(); actions.cycleMask(); }
      else if (key === 'l') { event.preventDefault(); actions.toggleShadowLoop(); }
      else if (key === 'm' && actions.toggleMark) { event.preventDefault(); actions.toggleMark(); }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [navigate, slug, prevTarget, nextTarget]);

  // Touch swipe left/right on the scrolling body to move between cards on phones.
  useEffect(() => {
    if (!scrollRoot || (!prevTarget && !nextTarget)) return undefined;
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let active = false;
    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) { active = false; return; }
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('button, a, input, textarea, .card-selection-toolbar, [data-no-swipe]')) { active = false; return; }
      startX = event.touches[0].clientX;
      startY = event.touches[0].clientY;
      startTime = Date.now();
      active = true;
    };
    const onTouchEnd = (event: TouchEvent) => {
      if (!active || !event.changedTouches.length) return;
      active = false;
      if (window.getSelection()?.isCollapsed === false) return;
      const dx = event.changedTouches[0].clientX - startX;
      const dy = event.changedTouches[0].clientY - startY;
      const dt = Date.now() - startTime;
      if (dt > 600 || Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy) * 1.6) return;
      const to = dx < 0 ? nextTarget : prevTarget;
      if (to) navigate(to, { replace: true });
    };
    scrollRoot.addEventListener('touchstart', onTouchStart, { passive: true });
    scrollRoot.addEventListener('touchend', onTouchEnd, { passive: true });
    return () => {
      scrollRoot.removeEventListener('touchstart', onTouchStart);
      scrollRoot.removeEventListener('touchend', onTouchEnd);
    };
  }, [scrollRoot, prevTarget, nextTarget, navigate]);

  if (!slug || !lesson.position || !lesson.total) return null;
  const pct = Math.min(100, Math.max(0, (lesson.position / lesson.total) * 100));
  return (
    <div className="lesson-card-pagerbar">
      <div className="lesson-card-progress" aria-hidden="true"><span style={{ width: `${pct}%` }} /></div>
      <nav className="lesson-card-pager" aria-label={fromSaved ? '还想练学习卡' : '本课学习卡'}>
        {lesson.prev && prevTarget
          ? <Link replace discover="none" to={prevTarget} aria-label={`上一句：${lesson.prev.title}`}><ChevronLeft aria-hidden="true" />上一句</Link>
          : <span className="is-edge">已是第一句</span>}
        <span className="lesson-card-position">
          {fromSaved ? '还想练 · ' : ''}第 {lesson.position} / {lesson.total} 句
        </span>
        {lesson.next && nextTarget
          ? <Link replace discover="none" to={nextTarget} aria-label={`下一句：${lesson.next.title}`}>下一句<ChevronRight aria-hidden="true" /></Link>
          : <span className="is-edge">已是最后一句</span>}
      </nav>
      {shortcuts && (
        <p className="lesson-shortcut-bar" aria-hidden="true">
          <span><kbd>Space</kbd> 朗读</span>
          <span><kbd>S</kbd> 慢速</span>
          {lesson.lead?.enAudio && <span><kbd>E</kbd> 英语</span>}
          <span><kbd>R</kbd> 注音</span>
          <span><kbd>H</kbd> 自测</span>
          <span><kbd>L</kbd> 跟读</span>
          {shortcuts.toggleMark && <span><kbd>M</kbd> 还想练</span>}
          <span><kbd>←</kbd><kbd>→</kbd> 翻句</span>
        </p>
      )}
    </div>
  );
}

/** Lead and related examples share the same script, languages and audio controls. */
export function LessonCardLead({
  lead,
  onClick,
  label = '这一句',
  variant = 'lead',
  shadowLoop = false,
  onToggleShadowLoop,
}: {
  label?: string;
  lead: NonNullable<LessonSource['lead']>;
  onClick: (event: ReactMouseEvent<HTMLDivElement>) => void;
  variant?: 'lead' | 'related';
  shadowLoop?: boolean;
  onToggleShadowLoop?: () => void;
}) {
  return (
    <div className={`lesson-card-lead${variant === 'related' ? ' is-related' : ''}`} role="group" aria-label={label} onClick={onClick}>
      {variant === 'related' && <span className="lesson-related-badge" aria-hidden="true">{label}</span>}
      <div className="lesson-lang-row" data-lang="ja">
        <span className="lesson-lang-tag" aria-hidden="true">JA</span>
        <div className="lesson-lang-copy">
          <p className="lesson-lead-ja lesson-card-ja" lang="ja">{lead.ruby ? lead.ruby.map((part, i) =>
            typeof part === 'string' ? part : <ruby key={i}>{part.base}<rt>{part.reading}</rt></ruby>) : lead.ja}</p>
          {!lead.ruby && <p className="lesson-card-kana lesson-lead-kana lesson-card-ja" lang="ja">{lead.reading}</p>}
        </div>
        <div className="lesson-lead-audio">
          <button type="button" className="audio-btn is-ja" data-src={lead.normal} aria-label={label + '：正常朗读'}><Play aria-hidden="true" />正常</button>
          <button type="button" className="audio-btn is-ja" data-src={lead.slow} aria-label={label + '：慢速朗读'}><Play aria-hidden="true" />慢速</button>
          {variant === 'lead' && onToggleShadowLoop && (
            <button
              type="button"
              className="lesson-shadow-btn"
              aria-pressed={shadowLoop}
              aria-label={shadowLoop ? '关闭单句跟读循环' : '开启单句跟读循环'}
              title="跟读循环：播完停顿 1.8 秒后自动重播 (L)"
              onClick={(event) => { event.stopPropagation(); onToggleShadowLoop(); }}
            >
              <Repeat aria-hidden="true" />跟读
            </button>
          )}
        </div>
      </div>
      {lead.en && (
        <div className="lesson-lang-row lesson-english" data-lang="en">
          <span className="lesson-lang-tag" aria-hidden="true">EN</span>
          <div className="lesson-lang-copy">
            <p lang="en">{lead.en}</p>
          </div>
          <div className="lesson-lead-audio">
            <button type="button" className="audio-btn is-en" data-src={lead.enAudio} aria-label={label + '：英语朗读'}><Play aria-hidden="true" />英语</button>
          </div>
        </div>
      )}
      <div className="lesson-lang-row" data-lang="zh">
        <span className="lesson-lang-tag" aria-hidden="true">中</span>
        <div className="lesson-lang-copy">
          <p className="lesson-card-zh lesson-lead-zh" lang="zh">{lead.zh}</p>
        </div>
      </div>
    </div>
  );
}

/** Toggle the server-side "还想练" mark without leaving the card reader, syncing cache and parent lesson page. */
export function LessonMarkButton({
  slug,
  id,
  mark,
  onToast,
}: {
  slug: string;
  id: string;
  mark: NonNullable<LessonSource['mark']>;
  onToast: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [token, setToken] = useState(mark.token);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setToken(mark.token);
  }, [mark.url, mark.token]);

  const marked = Boolean(token);

  async function toggle() {
    if (busy) return;
    setBusy(true);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 15000);
    try {
      const headers: Record<string, string> = { 'X-Nursery-Action': 'practice-mark' };
      if (token) headers['If-Match'] = `"${token}"`;
      const response = await fetch(mark.url, {
        method: token ? 'DELETE' : 'PUT',
        headers,
        credentials: 'same-origin',
        signal: controller.signal,
      });
      if (response.status === 412) {
        onToast('标记已在另一台设备更改，正在同步最新状态。');
        void queryClient.invalidateQueries({ queryKey: ['private-lesson-card', slug, id] });
        return;
      }
      if (!response.ok) throw new Error();
      const result = await response.json() as { success?: boolean; mark?: { token?: string } | null };
      if (!result?.success) throw new Error();
      const nextToken = result.mark?.token || '';
      setToken(nextToken);
      queryClient.setQueriesData<LessonSource | undefined>({ queryKey: ['private-lesson-card', slug, id] }, (current) => (
        current ? { ...current, mark: { url: mark.url, token: nextToken } } : current
      ));
      if (window.parent !== window) {
        window.parent.postMessage({ type: 'handbook:mark-changed', slug, id, token: nextToken }, window.location.origin);
      }
      onToast(nextToken ? '已加入「还想练」清单' : '已从「还想练」移除');
    } catch {
      onToast('没有收到保存确认，请刷新核对或重试。');
    } finally {
      window.clearTimeout(timer);
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      className="lesson-mark-btn"
      aria-pressed={marked}
      aria-label={marked ? '已标记还想练，点击取消' : '标记为还想练'}
      disabled={busy}
      onClick={() => void toggle()}
    >
      <Bookmark aria-hidden="true" />
      {busy ? '保存中…' : marked ? '已标还想练' : '还想练'}
    </button>
  );
}
