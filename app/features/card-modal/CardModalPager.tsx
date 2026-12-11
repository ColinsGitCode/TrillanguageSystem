import { useEffect } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { CardModalNavigation } from '../../lib/cards/types';

/**
 * Bottom paging bar, mobile horizontal swipe and desktop arrow navigation for
 * regular Cards Factory cards opened from a multi-card list.
 */
export function CardModalPager({
  navigation,
  scrollRoot,
  disabled = false,
  onNavigate,
}: {
  navigation: CardModalNavigation;
  scrollRoot: HTMLDivElement | null;
  disabled?: boolean;
  onNavigate: (go: () => void) => void;
}) {
  const { position, total, prevTitle, nextTitle, onPrev, onNext } = navigation;

  useEffect(() => {
    if (disabled || (!onPrev && !onNext)) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="tablist"], .manual-tag-dialog, .pronunciation-popover, .csa-gen-menu, .card-selection-toolbar, .note-exit-confirm')) return;
      if (event.key === 'ArrowLeft' && onPrev) {
        event.preventDefault();
        onNavigate(onPrev);
      } else if (event.key === 'ArrowRight' && onNext) {
        event.preventDefault();
        onNavigate(onNext);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [disabled, onPrev, onNext, onNavigate]);

  useEffect(() => {
    if (disabled || !scrollRoot || (!onPrev && !onNext)) return undefined;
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
      const go = dx < 0 ? onNext : onPrev;
      if (go) onNavigate(go);
    };
    scrollRoot.addEventListener('touchstart', onTouchStart, { passive: true });
    scrollRoot.addEventListener('touchend', onTouchEnd, { passive: true });
    return () => {
      scrollRoot.removeEventListener('touchstart', onTouchStart);
      scrollRoot.removeEventListener('touchend', onTouchEnd);
    };
  }, [disabled, scrollRoot, onPrev, onNext, onNavigate]);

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
