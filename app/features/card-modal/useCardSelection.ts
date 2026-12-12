import { useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react';
import type { CardAnnotation } from '../../lib/cards/cards-api';
import { createAnchor, resolveAnchor } from '../../lib/annotations/annotation-anchor.mjs';
import type { CardAnnotationSelector } from '../../lib/annotations/annotation-render.mjs';
import {
  pronunciationTokenForRange,
  rangeIntersectsPronunciationToken,
  selectPronunciationToken,
} from '../../lib/pronunciation/pronunciation-overlay';
import { inferLookupLanguage, isKeyboardSelectionKey } from './selection-actions';
import {
  annotationBounds,
  buildSelectionCandidate,
  buildWordRangeAtPoint,
  selectionRangeContainsPoint,
  type CardTextSelection,
  type SelectionScope,
} from './selection';

type Options = {
  contentRef: RefObject<HTMLDivElement | null>;
  includeLessonLead: boolean;
  annotations: CardAnnotation[];
  onNote: (capture: Pick<CardTextSelection, 'anchor' | 'annotationId'>, onSaved: () => void) => void;
  onChange: () => void;
  showToast: (message: string) => void;
};

export function useCardSelection({ contentRef, includeLessonLead, annotations, onNote, onChange, showToast }: Options) {
  const [selected, setSelected] = useState<CardTextSelection | null>(null);
  const [visible, setVisible] = useState(false);
  const active = useRef<CardTextSelection | null>(null);
  const sequence = useRef(0);
  // A structured lesson's lead sits beside the Markdown, not inside it.
  const selectionRoot = () => includeLessonLead
    ? contentRef.current?.closest<HTMLDivElement>('.card-reading-column') : contentRef.current;

  function update(next: Omit<CardTextSelection, 'occurrence'> | null) {
    const capture = next && { ...next, occurrence: ++sequence.current };
    active.current = capture;
    setSelected(capture);
    setVisible(Boolean(capture));
    onChange();
    return capture;
  }

  function clear() {
    window.getSelection()?.removeAllRanges();
    update(null);
  }

  // Async completions belong to a capture, not to a phrase that may be selected again.
  function clearCapture(owner: CardTextSelection | null) {
    if (!owner || active.current !== owner) return false;
    clear();
    return true;
  }

  function openNote(owner: CardTextSelection | null) {
    if (!owner) return;
    onNote(owner, () => {
      if (clearCapture(owner)) contentRef.current?.focus({ preventScroll: true });
    });
  }

  function activateAnnotation(annotationId: string, focusToolbar = false) {
    const container = contentRef.current;
    const item = annotations.find(entry => entry.id === annotationId);
    if (!container || !item || !annotationBounds(container, annotationId)) return;
    const phrase = item.selector.textQuote.exact;
    window.getSelection()?.removeAllRanges();
    const capture = update({
      root: container, phrase, contextText: phrase, annotationId, focusToolbar,
      language: inferLookupLanguage(phrase), pronunciationToken: null,
      range: null, anchor: item.selector, originalAnchor: null, scope: 'original',
    });
    if (item.noteText) openNote(capture);
  }

  function captureSelection(focusToolbar = false, ignoreAnnotationOverlap = false, scope?: SelectionScope) {
    const container = selectionRoot();
    if (!container) return;
    const candidate = buildSelectionCandidate(container);
    if (!candidate) { clear(); return; }
    const overlappingIds = new Set(
      Array.from(container.querySelectorAll<HTMLElement>('[data-annotation-id]'))
        .filter((node) => candidate.range.intersectsNode(node))
        .map((node) => node.dataset.annotationId)
        .filter((id): id is string => Boolean(id))
    );
    if (!ignoreAnnotationOverlap && overlappingIds.size === 1) {
      activateAnnotation([...overlappingIds][0], focusToolbar);
      return;
    }
    if (!ignoreAnnotationOverlap && overlappingIds.size > 1) {
      showToast('选区包含多个标记，请点击单个标记后操作');
      update(null);
      return;
    }
    let anchor: CardAnnotationSelector | null = null;
    try {
      anchor = createAnchor(container, candidate.range);
    } catch {
      // Copy and read-aloud still work when this selection cannot be anchored.
    }
    const isJapanese = rangeIntersectsPronunciationToken(container, candidate.range);
    update({
      root: container, phrase: candidate.normalized, contextText: candidate.contextText, focusToolbar,
      language: isJapanese ? 'ja' : inferLookupLanguage(candidate.normalized),
      pronunciationToken: pronunciationTokenForRange(container, candidate.range),
      annotationId: null, range: candidate.range.cloneRange(), anchor,
      originalAnchor: scope && selected ? selected.originalAnchor : anchor,
      scope: scope ?? 'original',
    });
  }

  async function changeSelectionScope(scope: SelectionScope) {
    const container = selectionRoot();
    const original = selected?.originalAnchor;
    if (!container || !original) return;
    const { resizeSelectionRange } = await import('./selection-scope.mjs');
    if (active.current !== selected || !container.isConnected) return;
    // Re-resolve after the lazy import: a background refresh may replace text nodes.
    const restored = resolveAnchor(container, original).range;
    const range = restored && (scope === 'original' ? restored : resizeSelectionRange(container, restored, scope));
    if (!range) { showToast('无法确定此范围，请手动调整选区'); return; }
    const selection = window.getSelection();
    selection?.removeAllRanges(); selection?.addRange(range);
    captureSelection(false, true, scope);
  }

  const captureFromKeyboard = useEffectEvent(() => captureSelection(true));
  useEffect(() => {
    let selecting = false;
    let frame = 0;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.shiftKey && isKeyboardSelectionKey(event.key)) {
        selecting = true;
      }
    };
    const captureKeyboardSelection = () => {
      if (!selecting) return;
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(captureFromKeyboard);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (!isKeyboardSelectionKey(event.key)) return;
      captureKeyboardSelection();
      selecting = false;
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('selectionchange', captureKeyboardSelection);
    document.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('selectionchange', captureKeyboardSelection);
      document.removeEventListener('keyup', onKeyUp, true);
    };
  }, []);

  const handleContentContextMenuCapture = (event: React.MouseEvent<HTMLDivElement>) => {
    const claimContextMenu = () => { event.preventDefault(); event.stopPropagation(); };
    const marker = (event.target as HTMLElement).closest<HTMLElement>('[data-annotation-id]');
    if (marker?.dataset.annotationId) {
      claimContextMenu();
      activateAnnotation(marker.dataset.annotationId, true);
      return;
    }
    const container = selectionRoot();
    if (!container) return;

    const current = buildSelectionCandidate(container);
    if (current && ((event.clientX === 0 && event.clientY === 0) || selectionRangeContainsPoint(current.range, event.clientX, event.clientY))) {
      claimContextMenu();
      window.requestAnimationFrame(() => captureSelection(true));
      return;
    }

    const storedRange = active.current?.range;
    if (storedRange && selectionRangeContainsPoint(storedRange, event.clientX, event.clientY)) {
      claimContextMenu();
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(storedRange.cloneRange());
      window.requestAnimationFrame(() => captureSelection(true));
      return;
    }

    const token = (event.target as HTMLElement).closest<HTMLElement>('.pronunciation-token');
    if (token && selectPronunciationToken(token)) {
      claimContextMenu();
      window.requestAnimationFrame(() => captureSelection(true, true));
      return;
    }

    const range = buildWordRangeAtPoint(container, event.clientX, event.clientY);
    if (range) {
      claimContextMenu();
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      window.requestAnimationFrame(() => captureSelection(true, true));
      return;
    }

    // Keep the browser's menu and existing selection when point APIs are unavailable.
  };

  return {
    selected, toolbar: visible ? selected : null, hideToolbar: () => setVisible(false),
    clear, clearIfCurrent: () => clearCapture(selected), openNote: () => openNote(selected),
    activateAnnotation, captureSelection, changeSelectionScope, handleContentContextMenuCapture,
  };
}
