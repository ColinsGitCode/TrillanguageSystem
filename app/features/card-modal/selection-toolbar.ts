import {
  useLayoutEffect,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from 'react';
import { annotationBounds, type CardTextSelection } from './selection';

// Position changes must not create a new selection or reset the toolbar controls.
export function useToolbarViewportClamp(
  selected: CardTextSelection,
  toolbarRef: RefObject<HTMLDivElement | null>,
  contentRef: RefObject<HTMLDivElement | null>,
) {
  const [position, setPosition] = useState({ left: 0, top: 0, placeBelow: false });
  useLayoutEffect(() => {
    const clampToViewport = () => {
      const node = toolbarRef.current;
      if (!node) return;
      const { range, annotationId } = selected;
      const rect = annotationId && contentRef.current
        ? annotationBounds(contentRef.current, annotationId)
        : range?.commonAncestorContainer.isConnected ? range.getBoundingClientRect() : null;
      if (!rect) return;
      const anchorLeft = rect.left + rect.width / 2;
      const { top: anchorTop, bottom: anchorBottom } = rect;
      const viewportPadding = 8;
      const dimensions = node.getBoundingClientRect();
      const halfWidth = dimensions.width / 2;
      const minimum = viewportPadding + halfWidth;
      const maximum = window.innerWidth - viewportPadding - halfWidth;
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
      setPosition(current => Math.abs(current.left - left) > 0.5 || Math.abs(current.top - top) > 0.5 || current.placeBelow !== placeBelow
        ? { left, top, placeBelow } : current);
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
  }, [selected, toolbarRef, contentRef]);
  return position;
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
