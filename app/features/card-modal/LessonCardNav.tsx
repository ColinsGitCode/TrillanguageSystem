import { useEffect, type MouseEvent as ReactMouseEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { ChevronLeft, ChevronRight, Play } from 'lucide-react';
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

/** The card's own sentence, first: Japanese, kana, normal and slow playback, then the Chinese. */
export function LessonCardLead({ lead, onClick }: { lead: NonNullable<LessonSource['lead']>; onClick: (event: ReactMouseEvent<HTMLDivElement>) => void }) {
  return (
    <div className="lesson-card-lead" role="group" aria-label="这一句" onClick={onClick}>
      <p className="lesson-lead-ja" lang="ja">{lead.ja}</p>
      <p className="lesson-card-kana lesson-lead-kana" lang="ja">{lead.reading}</p>
      <div className="lesson-lead-audio">
        <button type="button" className="audio-btn" data-src={lead.normal} aria-label="这一句：正常朗读"><Play aria-hidden="true" />正常</button>
        <button type="button" className="audio-btn" data-src={lead.slow} aria-label="这一句：慢速朗读"><Play aria-hidden="true" />慢速</button>
      </div>
      <p className="lesson-card-zh lesson-lead-zh">{lead.zh}</p>
    </div>
  );
}
