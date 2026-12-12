import { useEffect, useRef } from 'react';

type Action = () => void;

export type CardControls = {
  previous?: Action;
  next?: Action;
  playNormal?: Action;
  playSlow?: Action;
  playEnglish?: Action;
  toggleReadings?: Action;
  cycleMask?: Action;
  toggleShadowLoop?: Action;
  toggleMark?: Action;
};

const keys = new Map<string, keyof CardControls>([
  ['arrowleft', 'previous'], ['arrowright', 'next'], [' ', 'playNormal'],
  ['s', 'playSlow'], ['e', 'playEnglish'], ['r', 'toggleReadings'],
  ['h', 'cycleMask'], ['l', 'toggleShadowLoop'], ['m', 'toggleMark'],
]);
const reserved = [
  'input', 'textarea', 'select', '[contenteditable]:not([contenteditable="false"])',
  '[role="tablist"]', '[role="menu"]', '[role="slider"]', '[role="toolbar"]',
  '.manual-tag-dialog', '.pronunciation-popover', '.csa-gen-menu', '.card-selection-toolbar', '.note-exit-confirm',
].join(', ');

// Keep an in-progress swipe across renders, but never carry it across cards or a blocked overlay.
export function useCardControls(scrollRoot: HTMLElement | null, actions: CardControls, disabled: boolean, identity: string) {
  const current = useRef(actions);
  current.current = actions;
  useEffect(() => {
    if (!scrollRoot || disabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (window.getSelection()?.isCollapsed === false) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(reserved) || (event.key === ' ' && target?.closest('button, a'))) return;
      const key = keys.get(event.key.toLowerCase());
      if (!key || (event.repeat && key !== 'previous' && key !== 'next')) return;
      const action = current.current[key];
      if (!action) return;
      event.preventDefault();
      action();
    };

    let start: { x: number; y: number; at: number; id: number } | null = null;
    const cancel = () => { start = null; };
    const onStart = (event: TouchEvent) => {
      cancel();
      if (event.touches.length !== 1 || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest(reserved + ', button, a, [data-no-swipe]')) return;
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
      const action = dx < 0 ? current.current.next : current.current.previous;
      action?.();
    };
    window.addEventListener('keydown', onKeyDown);
    scrollRoot.addEventListener('touchstart', onStart, { passive: true });
    scrollRoot.addEventListener('touchcancel', cancel, { passive: true });
    scrollRoot.addEventListener('touchend', onEnd, { passive: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      scrollRoot.removeEventListener('touchstart', onStart);
      scrollRoot.removeEventListener('touchcancel', cancel);
      scrollRoot.removeEventListener('touchend', onEnd);
    };
  }, [scrollRoot, disabled, identity]);
}
