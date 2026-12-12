import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useBlocker } from 'react-router';
import type { NoteBinding } from './useCardAnnotations';

type NoteDraft = {
  binding: NoteBinding;
  onSaved: () => void;
  text: string;
  busy: boolean;
  error: string;
};

const DeferredSelectionNoteEditor = lazy(async () => {
  const module = await import('./SelectionNoteEditor');
  return { default: module.SelectionNoteEditor };
});

type Exit = 'note' | 'card' | 'delete' | 'route';
type Options = {
  onClose: () => void;
  onDelete: () => void;
  restoreFocus: () => void;
  showToast: (message: string) => void;
};

export function useCardNotes({ onClose, onDelete, restoreFocus, showToast }: Options) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const continueRef = useRef<HTMLButtonElement>(null);
  const [noteDraft, setNoteDraft] = useState<NoteDraft | null>(null);
  const noteBusy = Boolean(noteDraft?.busy);
  const [noteExit, setNoteExit] = useState<Exit | null>(null);
  const dirty = Boolean(noteDraft && noteDraft.text !== noteDraft.binding.initialText);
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

  function openNote(binding: NoteBinding | null, onSaved: () => void) {
    if (noteDraft) { focusNote(); showToast('请先保存或取消正在编辑的笔记'); return; }
    if (!binding) { showToast('当前卡片无法添加笔记，请刷新后重试'); return; }
    setNoteDraft({ binding, onSaved, text: binding.initialText, busy: false, error: '' });
  }

  async function saveNote() {
    if (!noteDraft || noteDraft.busy || !noteDraft.text.trim()) return;
    setNoteDraft({ ...noteDraft, busy: true, error: '' });
    const result = await noteDraft.binding.save(noteDraft.text.trim());
    if (result !== 'saved') {
      const error = result === 'conflict'
        ? '笔记保存失败：卡片或标记已变化。草稿已保留，请核对最新内容后再保存。'
        : '笔记保存失败，草稿已保留。请检查连接后重试。';
      setNoteDraft({ ...noteDraft, error });
      return;
    }
    setNoteDraft(null);
    noteDraft.onSaved();
    showToast('笔记已保存，再次点击标记可查看');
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
    if (noteDraft?.binding.annotationId !== id || !dirty) return true;
    showToast('请先保存或取消此标记的笔记修改');
    focusNote();
    return false;
  }

  function onRemoved(id: string) {
    setNoteDraft(draft => draft?.binding.annotationId === id && draft.text === draft.binding.initialText ? null : draft);
  }

  const panel = <>
    {noteDraft && (
      <Suspense fallback={<div className="card-note-panel" role="status">正在载入笔记…</div>}>
        <div className="card-note-panel">
          <DeferredSelectionNoteEditor
            quote={noteDraft.binding.quote} text={noteDraft.text} inputRef={inputRef}
            dirty={dirty} busy={noteBusy} error={noteDraft.error}
            onChange={text => setNoteDraft(current => current ? { ...current, text } : null)}
            onClose={() => requestNoteExit('note')} onSave={saveNote}
          />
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
