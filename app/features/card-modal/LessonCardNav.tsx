import { useEffect, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Bookmark, ChevronLeft, ChevronRight, Play } from 'lucide-react';
import type { CardSelection } from '../factory/types';

// Course (lesson) cards inside the card reader: the title split for narrow
// screens, the pager between one lesson's cards, and the lead sentence block.

type LessonSource = NonNullable<CardSelection['lessonSource']>;

/** "熱が出ました：发烧了" → ["熱が出ました", "发烧了"], so a phone can put the Chinese on its own line. */
export function splitLessonTitle(title: string): [string, string] {
  const at = title.indexOf('：');
  return at > 0 ? [title.slice(0, at), title.slice(at + 1)] : [title, ''];
}

const lessonCardHref = (slug: string, id: string) => '/lesson-card/' + encodeURIComponent(slug) + '/' + encodeURIComponent(id);

/**
 * Paging through one lesson's cards: a bar below the scrolling card, so it is always in reach,
 * and the arrow keys when focus is not in a control that uses them.
 */
export function LessonCardPager({ lesson }: { lesson: LessonSource }) {
  const navigate = useNavigate();
  const slug = lesson.slug || '';
  const prevId = lesson.prev?.id;
  const nextId = lesson.next?.id;
  useEffect(() => {
    if (!slug) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const to = event.key === 'ArrowLeft' ? prevId : event.key === 'ArrowRight' ? nextId : undefined;
      if (!to) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="tablist"], [role="menu"], [role="slider"], [role="toolbar"], .card-selection-toolbar, .note-exit-confirm')) return;
      if (window.getSelection()?.isCollapsed === false) return;
      event.preventDefault();
      navigate(lessonCardHref(slug, to), { replace: true });
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [navigate, slug, prevId, nextId]);
  if (!slug || !lesson.position || !lesson.total) return null;
  return (
    <div className="lesson-card-pagerbar">
      <nav className="lesson-card-pager" aria-label="本课学习卡">
        {lesson.prev
          ? <Link replace discover="none" to={lessonCardHref(slug, lesson.prev.id)} aria-label={`上一句：${lesson.prev.title}`}><ChevronLeft aria-hidden="true" />上一句</Link>
          : <span className="is-edge">已是第一句</span>}
        <span className="lesson-card-position">第 {lesson.position} / {lesson.total} 句</span>
        {lesson.next
          ? <Link replace discover="none" to={lessonCardHref(slug, lesson.next.id)} aria-label={`下一句：${lesson.next.title}`}>下一句<ChevronRight aria-hidden="true" /></Link>
          : <span className="is-edge">已是最后一句</span>}
      </nav>
    </div>
  );
}

/** Lead and related examples share the same script, languages and audio controls. */
export function LessonCardLead({
  lead,
  onClick,
  label = '这一句',
  variant = 'lead',
}: {
  label?: string;
  lead: NonNullable<LessonSource['lead']>;
  onClick: (event: ReactMouseEvent<HTMLDivElement>) => void;
  variant?: 'lead' | 'related';
}) {
  return (
    <div className={`lesson-card-lead${variant === 'related' ? ' is-related' : ''}`} role="group" aria-label={label} onClick={onClick}>
      {variant === 'related' && <span className="lesson-related-badge" aria-hidden="true">{label}</span>}
      <div className="lesson-lang-row" data-lang="ja">
        <span className="lesson-lang-tag" aria-hidden="true">JA</span>
        <div className="lesson-lang-copy">
          <p className="lesson-lead-ja" lang="ja">{lead.ruby ? lead.ruby.map((part, i) =>
            typeof part === 'string' ? part : <ruby key={i}>{part.base}<rt>{part.reading}</rt></ruby>) : lead.ja}</p>
          {!lead.ruby && <p className="lesson-card-kana lesson-lead-kana" lang="ja">{lead.reading}</p>}
        </div>
        <div className="lesson-lead-audio">
          <button type="button" className="audio-btn is-ja" data-src={lead.normal} aria-label={label + '：正常朗读'}><Play aria-hidden="true" />正常</button>
          <button type="button" className="audio-btn is-ja" data-src={lead.slow} aria-label={label + '：慢速朗读'}><Play aria-hidden="true" />慢速</button>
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
      queryClient.setQueryData<LessonSource | undefined>(['private-lesson-card', slug, id], (current) => (
        current ? { ...current, mark: { url: mark.url, token: nextToken } } : current
      ));
      if (window.parent !== window) {
        window.parent.postMessage({ type: 'handbook:mark-changed', id, token: nextToken }, window.location.origin);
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
