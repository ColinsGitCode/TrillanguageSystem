import { useEffect, useEffectEvent, useRef, type MouseEvent, type RefObject } from 'react';
import { selectPronunciationToken } from '../../lib/pronunciation/pronunciation-overlay';
import { isKeyboardSelectionKey } from './selection-actions';
import {
  buildSelectionCandidate, buildWordRangeAtPoint, restoreSelectionRange, selectionRangeContainsPoint,
  setBrowserRange, type CardTextSelection,
} from './selection';

type Options = {
  selectionRoot: () => HTMLElement | null | undefined;
  active: RefObject<CardTextSelection | null>;
  captureSelection: (focus: boolean, ignoreAnnotations?: boolean) => void;
  activateAnnotation: (id: string, focus: boolean) => void;
};

function contextTarget(root: HTMLElement, event: MouseEvent, stored: CardTextSelection | null) {
  const { clientX: x, clientY: y } = event;
  const current = buildSelectionCandidate(root);
  if (current && ((!x && !y) || selectionRangeContainsPoint(current.range, x, y))) return 'selection';

  if (stored?.root === root && stored.range) {
    const range = stored.range.collapsed || !root.contains(stored.range.commonAncestorContainer)
      ? restoreSelectionRange(root, stored.anchor) : stored.range;
    if (range && selectionRangeContainsPoint(range, x, y) && setBrowserRange(range.cloneRange())) return 'selection';
  }
  const token = event.target instanceof Element && event.target.closest<HTMLElement>('.pronunciation-token');
  if (token && selectPronunciationToken(token)) return 'word';
  const word = buildWordRangeAtPoint(root, x, y);
  return word && setBrowserRange(word) ? 'word' : null;
}

export function useSelectionInput({ selectionRoot, active, captureSelection, activateAnnotation }: Options) {
  const frame = useRef(0);
  function schedule(root: HTMLElement, ignoreAnnotations = false) {
    const owner = active.current;
    window.cancelAnimationFrame(frame.current);
    frame.current = window.requestAnimationFrame(() => {
      if (root.isConnected && active.current === owner && selectionRoot() === root) {
        captureSelection(true, ignoreAnnotations);
      }
    });
  }

  const keyboardRoot = useEffectEvent((event: KeyboardEvent) => {
    const root = selectionRoot();
    const target = event.target;
    if (!root || !(target instanceof Element) || !root.contains(target)) return null;
    return target.closest('input, textarea, select, button, [contenteditable="true"]') ? null : root;
  });
  const scheduleKeyboard = useEffectEvent((root: HTMLElement) => schedule(root));
  useEffect(() => {
    let selecting: HTMLElement | null = null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isKeyboardSelectionKey(event.key)) return;
      selecting = event.shiftKey && !event.isComposing ? keyboardRoot(event) : null;
    };
    const queue = () => { if (selecting) scheduleKeyboard(selecting); };
    const onKeyUp = (event: KeyboardEvent) => {
      if (!isKeyboardSelectionKey(event.key)) return;
      queue();
      selecting = null;
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('selectionchange', queue);
    document.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.cancelAnimationFrame(frame.current);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('selectionchange', queue);
      document.removeEventListener('keyup', onKeyUp, true);
    };
  }, []);

  return (event: MouseEvent<HTMLDivElement>) => {
    const root = selectionRoot();
    if (!root) return;
    const marker = event.target instanceof Element && event.target.closest<HTMLElement>('[data-annotation-id]');
    const id = marker && marker.dataset.annotationId;
    const target = id ? 'annotation' : contextTarget(root, event, active.current);
    if (!target) return; // Leave the browser menu alone when point lookup is unavailable.
    event.preventDefault();
    event.stopPropagation();
    if (id) activateAnnotation(id, true);
    else schedule(root, target === 'word');
  };
}
