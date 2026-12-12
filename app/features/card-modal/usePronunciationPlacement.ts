import { useLayoutEffect, useRef } from 'react';
import { pronunciationTokenRect } from '../../lib/pronunciation/pronunciation-overlay';

const gap = 8;

// The two editors, pending-candidate actions and validation messages all change the panel height.
export function usePronunciationPlacement(anchor: { trigger: HTMLElement } | null, scrollRoot: HTMLDivElement | null) {
  const panelRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel || !anchor || !scrollRoot) return;
    const place = () => {
      const bounds = scrollRoot.getBoundingClientRect();
      const minTop = Math.max(0, bounds.top) + gap;
      const bottom = Math.min(window.innerHeight, bounds.bottom) - gap;
      panel.style.maxHeight = Math.max(0, bottom - minTop) + 'px';
      const { width, height } = panel.getBoundingClientRect();
      const word = pronunciationTokenRect(anchor.trigger);
      const below = word.bottom + gap;
      const above = word.top - height - gap;
      const preferred = below + height > bottom && above >= minTop ? above : below;
      const left = word.left + (word.width - width) / 2;
      panel.style.top = Math.max(minTop, Math.min(preferred, bottom - height)) + 'px';
      panel.style.left = Math.max(12, Math.min(left, window.innerWidth - width - 12)) + 'px';
    };
    place();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    observer?.observe(panel);
    observer?.observe(scrollRoot);
    window.addEventListener('resize', place);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [anchor, scrollRoot]);
  return panelRef;
}
