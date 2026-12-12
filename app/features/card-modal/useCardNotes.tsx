import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useBlocker } from 'react-router';
import type { CardAnnotationSelector } from '../../lib/annotations/annotation-render.mjs';
import type { AnnotationTarget, CardAnnotation } from '../../lib/cards/cards-api';
import type { NoteDraft } from './SelectionNoteEditor';

const DeferredSelectionNoteEditor = lazy(async () => {
  const module = await import('./SelectionNoteEditor');
  return { default: module.SelectionNoteEditor };
});

type Exit = 'note' | 'card' | 'delete' | 'route';
type Options = {
  onClose: () => void;
  onDelete: () => void;
  restoreFocus: () => void;
  onSaved: (annotation: CardAnnotation) => void;
  showToast: (message: string) => void;
};

export function useCardNotes({ onClose, onDelete, restoreFocus, onSaved, showToast }: Options) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const continueRef = useRef<HTMLButtonElement>(null);
  const [noteDraft, setNoteDraft] = useState<NoteDraft | null>(null);
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteExit, setNoteExit] = useState<Exit | null>(null);
  const dirty = Boolean(noteDraft && noteDraft.text !== noteDraft.initialText);
  const routeBlocker = useBlocker(noteBusy || dirty);
  useEffect(() => {
    if (routeBlocker.state === 'blocked') setNoteExit('route');
  }, [routeBlocker.state]);
  const cancelNoteExit = () => {
    if (routeBlocker.state === 'blocked') routeBlocker.reset();
    setNoteExit(null);
    focusNote();
  };

  useEffect(() => {
    if (!noteExit) return;
    const frame = window.requestAnimationFrame(() => {
      continueRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [noteExit]);

  useEffect(() => {
    if (!dirty && !noteBusy) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty, noteBusy]);

  const focusNote = () => window.requestAnimationFrame(() => {
    inputRef.current?.focus({ preventScroll: true });
  });
  const finishNoteExit = (action: Exit) => {
    if (noteBusy) return;
    setNoteDraft(null);
    setNoteExit(null);
    if (action === 'route' && routeBlocker.state === 'blocked') routeBlocker.proceed();
    else if (action === 'card') onClose();
    else if (action === 'delete') onDelete();
    else restoreFocus();
  };
  const requestNoteExit = (action: Exclude<Exit, 'route'>) => {
    if (noteBusy) { showToast('正在保存笔记，请稍候'); return; }
    if (dirty) setNoteExit(action);
    else finishNoteExit(action);
  };

  function openNote(target: AnnotationTarget | null | undefined, anchor: CardAnnotationSelector | null, annotation?: CardAnnotation) {
    if (noteDraft) { focusNote(); showToast('请先保存或取消正在编辑的笔记'); return; }
    const selector = annotation?.selector ?? anchor;
    if (!target || !selector) { showToast('当前卡片无法添加笔记，请刷新后重试'); return; }
    // Capture the anchor and expected version once; later selections cannot retarget this draft.
    const initialText = annotation?.noteText || '';
    setNoteDraft({
      initialText, text: initialText, selector, generationId: target.targetId, targetRevision: target.targetRevision,
      existing: annotation ? { id: annotation.id, version: annotation.version } : null,
    });
  }

  function prepareNavigation() {
    if (noteBusy || dirty) {
      showToast('请先保存或取消当前笔记修改再切卡');
      focusNote();
      return false;
    }
    setNoteDraft(null);
    return true;
  }

  function canRemove(id: string) {
    if (noteBusy) return false;
    if (noteDraft?.existing?.id !== id || !dirty) return true;
    showToast('请先保存或取消此标记的笔记修改');
    focusNote();
    return false;
  }

  function onRemoved(id: string) {
    setNoteDraft(draft => draft?.existing?.id === id && draft.text === draft.initialText ? null : draft);
  }

  const panel = <>
    {noteDraft && (
      <Suspense fallback={<div className="card-note-panel" role="status">正在载入笔记…</div>}>
        <div className="card-note-panel">
          <DeferredSelectionNoteEditor draft={noteDraft} inputRef={inputRef}
            onChange={(text) => setNoteDraft((current) => current ? { ...current, text } : null)}
            onBusyChange={setNoteBusy} onClose={() => requestNoteExit('note')} onToast={showToast}
            onSaved={(annotation) => {
              setNoteDraft(null);
              onSaved(annotation);
            }} />
        </div>
      </Suspense>
    )}
    {noteExit && (
      <div className="note-exit-backdrop" onKeyDown={(event) => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelNoteExit(); }
        if (event.key === 'Tab') {
          event.preventDefault();
          const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button');
          (document.activeElement === buttons[0] ? buttons[1] : buttons[0])?.focus();
        }
      }}>
        <div className="note-exit-confirm" role="alertdialog" aria-modal="true" aria-labelledby="note-exit-title" aria-describedby="note-exit-description">
          <strong id="note-exit-title">笔记尚未保存</strong>
          <p id="note-exit-description">离开会丢弃这次修改。可以继续编辑并保存。</p>
          <button ref={continueRef} type="button" autoFocus onClick={cancelNoteExit}>继续编辑</button>
          <button type="button" className="danger-button" disabled={noteBusy} onClick={() => finishNoteExit(noteExit)}>放弃修改{noteExit === 'card' ? '并关闭' : ''}</button>
        </div>
      </div>
    )}
  </>;

  return {
    hasDraft: Boolean(noteDraft), dismissConfirmation: noteExit ? cancelNoteExit : null,
    panel, openNote, requestNoteExit, prepareNavigation, canRemove, onRemoved,
  };
}
