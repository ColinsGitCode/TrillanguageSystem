import { useLayoutEffect, useRef, type RefObject } from 'react';
import { Link } from 'react-router';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { LessonCardNeighbor, LessonSource } from '../../lib/cards/types';
import type { useCardNavigation } from './useCardNavigation';
import { useCardSwipe } from './useCardSwipe';

type Pager = NonNullable<ReturnType<typeof useCardNavigation>>;
type StepProps = {
  control: RefObject<HTMLElement | null>;
  back: boolean;
  lesson: LessonSource | null;
  neighbor?: LessonCardNeighbor | null;
  title?: string | null;
  onClick?: (() => void) | null;
};

function Step({ control, back, lesson, neighbor, title, onClick }: StepProps) {
  const unit = lesson ? '句' : '张';
  const text = (back ? '上一' : '下一') + unit;
  const name = neighbor?.title ?? title;
  const label = name ? text + '：' + name : text;
  const content = <>{back && <ChevronLeft aria-hidden="true" />}{text}{!back && <ChevronRight aria-hidden="true" />}</>;
  const setControl = (node: HTMLElement | null) => { control.current = node; };
  if (lesson?.slug && neighbor) {
    const slug = encodeURIComponent(neighbor.slug || lesson.slug);
    const path = '/lesson-card/' + slug + '/' + encodeURIComponent(neighbor.id);
    const href = lesson.fromSaved ? path + '?from=saved' : path;
    return <Link ref={setControl} replace discover="none" to={href} aria-label={label}>{content}</Link>;
  }
  if (!lesson && onClick) {
    return <button ref={setControl} type="button" onClick={onClick} aria-label={label}>{content}</button>;
  }
  return <span className="is-edge">{back ? '已是第一' : '已是最后一'}{unit}</span>;
}

export function CardModalPager({ pager }: { pager: Pager }) {
  useCardSwipe(pager);
  const { previous, next, navigation, lesson, switchCard, position, total } = pager;
  const { onPrev, onNext, prevTitle, nextTitle } = navigation ?? {};
  const activeButton = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    // Only replace focus lost when the active button disappears at a list edge.
    if (activeButton.current && !activeButton.current.isConnected && document.activeElement === document.body) {
      (previous.current || next.current)?.focus({ preventScroll: true });
    }
    activeButton.current = null;
  }, [position, previous, next]);
  const move = (control: RefObject<HTMLElement | null>, go: () => void) => switchCard(() => {
    activeButton.current = document.activeElement === control.current ? control.current : null;
    go();
  });
  const isLesson = Boolean(lesson);
  const fromSaved = lesson?.fromSaved;
  const unit = isLesson ? '句' : '张';
  const label = fromSaved ? '还想练学习卡' : isLesson ? '本课学习卡' : '卡片库切卡';
  const pct = Math.min(100, Math.max(0, (position / total) * 100));
  return (
    <div className="lesson-card-pagerbar" data-testid={isLesson ? undefined : 'card-modal-pagerbar'}>
      <div className="lesson-card-progress" aria-hidden="true"><span style={{ width: `${pct}%` }} /></div>
      <nav className="lesson-card-pager" aria-label={label}>
        <Step control={previous} back lesson={lesson} neighbor={lesson?.prev} title={prevTitle}
          onClick={onPrev && (() => move(previous, onPrev))} />
        <span className="lesson-card-position" aria-live="polite" aria-atomic="true">
          {fromSaved ? '还想练 · ' : ''}第 {position} / {total} {unit}
        </span>
        <Step control={next} back={false} lesson={lesson} neighbor={lesson?.next} title={nextTitle}
          onClick={onNext && (() => move(next, onNext))} />
      </nav>
      <p className="lesson-shortcut-bar" aria-hidden="true">
        <span><kbd>Space</kbd> {isLesson ? '朗读' : '日语'}</span>
        {isLesson && <span><kbd>S</kbd> 慢速</span>}
        {(!lesson || lesson.lead?.enAudio) && <span><kbd>E</kbd> 英语</span>}
        <span><kbd>R</kbd> 注音</span>
        <span><kbd>H</kbd> 自测</span>
        {isLesson && <span><kbd>L</kbd> 跟读</span>}
        {lesson?.mark && <span><kbd>M</kbd> 还想练</span>}
        <span><kbd>←</kbd><kbd>→</kbd> {isLesson ? '翻句' : '切卡'}</span>
      </p>
    </div>
  );
}
