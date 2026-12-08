import {
  useLayoutEffect,
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type SetStateAction,
} from 'react';
import type { PronunciationToken } from '../../lib/pronunciation/pronunciation-overlay';
import type { CardLookupLanguage } from './selection-actions';

// The floating selection toolbar's position and keyboard behaviour.

export type SelectionToolbarState = {
  top: number;
  left: number;
  anchorLeft: number;
  anchorTop: number;
  anchorBottom: number;
  placeBelow: boolean;
  phrase: string;
  rawText: string;
  annotationId: string | null;
  language: CardLookupLanguage | null;
  pronunciationToken: PronunciationToken | null;
  contextText: string;
};

type ElementRef<T> = { readonly current: T | null };

/**
 * Keeps the toolbar inside the viewport next to its selection or highlight,
 * re-measuring when the toolbar, the card body or the viewport resizes.
 */
export function useToolbarViewportClamp(
  toolbar: SelectionToolbarState | null,
  setToolbar: Dispatch<SetStateAction<SelectionToolbarState | null>>,
  { toolbarRef, contentRef, selectedRangeRef }: {
    toolbarRef: ElementRef<HTMLDivElement>;
    contentRef: ElementRef<HTMLDivElement>;
    selectedRangeRef: ElementRef<Range>;
  },
) {
  useLayoutEffect(() => {
    if (!toolbar) return;
    const clampToViewport = () => {
      const node = toolbarRef.current;
      if (!node) return;
      const viewportPadding = 8;
      const dimensions = node.getBoundingClientRect();
      const range = selectedRangeRef.current;
      let anchorRect = range?.commonAncestorContainer.isConnected ? range.getBoundingClientRect() : null;
      if (toolbar.annotationId && contentRef.current) {
        const fragments = Array.from(contentRef.current.querySelectorAll<HTMLElement>('[data-annotation-id]'))
          .filter((element) => element.dataset.annotationId === toolbar.annotationId)
          .map((element) => element.getBoundingClientRect()).filter((rect) => rect.width > 0);
        if (fragments.length) {
          const left = Math.min(...fragments.map((rect) => rect.left));
          const top = Math.min(...fragments.map((rect) => rect.top));
          anchorRect = new DOMRect(left, top,
            Math.max(...fragments.map((rect) => rect.right)) - left,
            Math.max(...fragments.map((rect) => rect.bottom)) - top);
        }
      }
      const halfWidth = dimensions.width / 2;
      const minimum = viewportPadding + halfWidth;
      const maximum = window.innerWidth - viewportPadding - halfWidth;
      setToolbar((current) => {
        if (!current) return current;
        const anchorLeft = anchorRect?.width ? anchorRect.left + anchorRect.width / 2 : current.anchorLeft;
        const anchorTop = anchorRect?.width ? anchorRect.top : current.anchorTop;
        const anchorBottom = anchorRect?.width ? anchorRect.bottom : current.anchorBottom;
        const left = minimum > maximum
          ? window.innerWidth / 2
          : Math.min(maximum, Math.max(minimum, anchorLeft));
        const aboveSpace = anchorTop - viewportPadding * 2;
        const belowSpace = window.innerHeight - anchorBottom - viewportPadding * 2;
        const placeBelow = aboveSpace < dimensions.height && belowSpace > aboveSpace;
        const placementTop = placeBelow ? anchorBottom : anchorTop;
        const minimumTop = placeBelow ? 0 : dimensions.height + (viewportPadding * 2);
        const maximumTop = placeBelow
          ? window.innerHeight - dimensions.height - (viewportPadding * 2)
          : window.innerHeight - viewportPadding;
        const top = minimumTop > maximumTop
          ? window.innerHeight / 2
          : Math.min(maximumTop, Math.max(minimumTop, placementTop));
        return Math.abs(current.left - left) > 0.5 || Math.abs(current.top - top) > 0.5 || current.placeBelow !== placeBelow
          || Math.abs(current.anchorLeft - anchorLeft) > 0.5 || Math.abs(current.anchorTop - anchorTop) > 0.5 || Math.abs(current.anchorBottom - anchorBottom) > 0.5
          ? { ...current, left, top, placeBelow, anchorLeft, anchorTop, anchorBottom }
          : current;
      });
    };
    clampToViewport();
    // ResizeObserver, visualViewport and window resize may fire in one frame.
    // Measure once, keeping the first placement synchronous to avoid a flash.
    let frame = 0;
    const scheduleClamp = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => { frame = 0; clampToViewport(); });
    };
    const resizeObserver = typeof ResizeObserver === 'function'
      ? new ResizeObserver(scheduleClamp)
      : null;
    if (resizeObserver && toolbarRef.current) resizeObserver.observe(toolbarRef.current);
    if (resizeObserver && contentRef.current) resizeObserver.observe(contentRef.current);
    window.addEventListener('resize', scheduleClamp);
    window.visualViewport?.addEventListener('resize', scheduleClamp);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      window.removeEventListener('resize', scheduleClamp);
      window.visualViewport?.removeEventListener('resize', scheduleClamp);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- re-measures only when the toolbar position fields change
  }, [
    toolbar?.annotationId,
    toolbar?.anchorLeft,
    toolbar?.left,
    toolbar?.phrase,
    toolbar?.placeBelow,
    toolbar?.top,
  ]);
}

export function preserveSelectionOutsideActions(event: ReactMouseEvent<HTMLDivElement>) {
  if (!(event.target instanceof HTMLElement) || !event.target.closest('button, input, select, textarea')) event.preventDefault();
}

export function handleToolbarKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
  if (event.defaultPrevented || !(event.target instanceof Element)
    || !event.currentTarget.contains(event.target)
    || event.target.closest('.csa-reading-details, .csa-tts-language, [role="menu"]')) return;
  if (event.currentTarget.hasAttribute('focusgroup')) return;
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
  if (event.target instanceof HTMLSelectElement && ['Home', 'End'].includes(event.key)) return;
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const buttons = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), select:not([disabled])')
  ).filter((button) => button.offsetParent !== null && !button.closest('[role="menu"], [role="dialog"] .csa-tts-language, .csa-reading-details'));
  if (!buttons.length) return;
  const currentIndex = buttons.indexOf(document.activeElement as HTMLElement);
  const nextIndex = event.key === 'Home'
    ? 0
    : event.key === 'End'
      ? buttons.length - 1
      : event.key === 'ArrowLeft'
        ? (currentIndex <= 0 ? buttons.length - 1 : currentIndex - 1)
        : (currentIndex + 1) % buttons.length;
  event.preventDefault();
  buttons[nextIndex]?.focus();
}
