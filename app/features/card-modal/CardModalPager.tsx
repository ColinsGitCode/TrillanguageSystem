import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { CardModalNavigation } from '../../lib/cards/types';

// Render the controls only; keyboard and swipe input use the same guard in CardModal.
export function CardModalPager({
  navigation,
  onNavigate,
}: {
  navigation: CardModalNavigation;
  onNavigate: (go: () => void) => void;
}) {
  const { position, total, prevTitle, nextTitle, onPrev, onNext } = navigation;

  const pct = Math.min(100, Math.max(0, (position / total) * 100));
  return (
    <div className="lesson-card-pagerbar" data-testid="card-modal-pagerbar">
      <div className="lesson-card-progress" aria-hidden="true"><span style={{ width: `${pct}%` }} /></div>
      <nav className="lesson-card-pager" aria-label="卡片库切卡">
        {onPrev
          ? (
            <button type="button" aria-label={prevTitle ? `上一张：${prevTitle}` : '上一张'} onClick={() => onNavigate(onPrev)}>
              <ChevronLeft aria-hidden="true" />上一张
            </button>
          )
          : <span className="is-edge">已是第一张</span>}
        <span className="lesson-card-position">第 {position} / {total} 张</span>
        {onNext
          ? (
            <button type="button" aria-label={nextTitle ? `下一张：${nextTitle}` : '下一张'} onClick={() => onNavigate(onNext)}>
              下一张<ChevronRight aria-hidden="true" />
            </button>
          )
          : <span className="is-edge">已是最后一张</span>}
      </nav>
      <p className="lesson-shortcut-bar" aria-hidden="true">
        <span><kbd>Space</kbd> 日语</span>
        <span><kbd>E</kbd> 英语</span>
        <span><kbd>R</kbd> 注音</span>
        <span><kbd>H</kbd> 自测</span>
        <span><kbd>←</kbd><kbd>→</kbd> 切卡</span>
      </p>
    </div>
  );
}
