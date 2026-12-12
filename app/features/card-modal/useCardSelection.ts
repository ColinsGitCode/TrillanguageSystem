import { useRef, useState, type RefObject } from 'react';
import type { CardAnnotation } from '../../lib/cards/cards-api';
import { inferLookupLanguage } from './selection-actions';
import { readCardSelection, type SelectionCapture, type SelectionResize } from './selection-capture';
import { annotationBounds, setBrowserRange, type CardTextSelection, type SelectionScope } from './selection';
import { useSelectionInput } from './useSelectionInput';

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

  function update(next: SelectionCapture | null) {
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

  function captureSelection(focusToolbar = false, ignoreAnnotations = false, resize?: SelectionResize) {
    const root = selectionRoot();
    if (!root) return;
    const result = readCardSelection(root, focusToolbar, ignoreAnnotations, resize);
    if (!result) {
      if (resize) showToast('无法确定此范围，请手动调整选区');
      else clear();
      return;
    }
    if (result.kind === 'annotation') return activateAnnotation(result.id, focusToolbar);
    if (result.kind === 'multiple') {
      showToast('选区包含多个标记，请点击单个标记后操作');
      update(null);
      return;
    }
    // Commit only after the same text and block checks as a manual selection.
    if (resize && result.selection.range && !setBrowserRange(result.selection.range.cloneRange())) return;
    update(result.selection);
  }

  function applySelectionScope(scope: SelectionScope, range: Range) {
    if (!selected || active.current !== selected || selectionRoot() !== selected.root) return;
    captureSelection(false, true, { scope, range, originalAnchor: selected.originalAnchor });
  }

  const handleContentContextMenuCapture = useSelectionInput({
    selectionRoot, active, captureSelection, activateAnnotation,
  });

  return {
    selected, toolbar: visible ? selected : null, hideToolbar: () => setVisible(false),
    clear, clearIfCurrent: () => clearCapture(selected), openNote: () => openNote(selected),
    activateAnnotation, captureSelection, applySelectionScope, handleContentContextMenuCapture,
  };
}
