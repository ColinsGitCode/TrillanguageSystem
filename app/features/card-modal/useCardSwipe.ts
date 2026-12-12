import { useEffect, type RefObject } from 'react';
import { reservedCardTargets } from './useCardControls';

type SwipeOptions = {
  identity: string;
  scrollRoot: HTMLElement | null;
  disabled: boolean;
  previous: RefObject<HTMLElement | null>;
  next: RefObject<HTMLElement | null>;
};

// Keep an in-progress swipe across renders, but never across cards or a blocked overlay.
export function useCardSwipe({ identity, scrollRoot, disabled, previous, next }: SwipeOptions) {
  useEffect(() => {
    if (!scrollRoot || disabled) return;
    let start: { x: number; y: number; at: number; id: number } | null = null;
    const cancel = () => { start = null; };
    const onStart = (event: TouchEvent) => {
      cancel();
      if (event.touches.length !== 1 || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest(reservedCardTargets + ', button, a, [data-no-swipe]')) return;
      const touch = event.touches[0];
      start = { x: touch.clientX, y: touch.clientY, at: event.timeStamp, id: touch.identifier };
    };
    const onEnd = (event: TouchEvent) => {
      const origin = start;
      cancel();
      const touch = event.changedTouches[0];
      if (!origin || !touch || touch.identifier !== origin.id || event.touches.length || event.defaultPrevented) return;
      if (window.getSelection()?.isCollapsed === false) return;
      const dx = touch.clientX - origin.x;
      const dy = touch.clientY - origin.y;
      if (event.timeStamp - origin.at > 600 || Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy) * 1.6) return;
      (dx < 0 ? next : previous).current?.click();
    };
    scrollRoot.addEventListener('touchstart', onStart, { passive: true });
    scrollRoot.addEventListener('touchcancel', cancel, { passive: true });
    scrollRoot.addEventListener('touchend', onEnd, { passive: true });
    return () => {
      scrollRoot.removeEventListener('touchstart', onStart);
      scrollRoot.removeEventListener('touchcancel', cancel);
      scrollRoot.removeEventListener('touchend', onEnd);
    };
  }, [scrollRoot, disabled, identity, previous, next]);
}
