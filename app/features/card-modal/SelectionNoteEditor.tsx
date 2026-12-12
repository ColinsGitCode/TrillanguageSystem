import { useId, type Ref } from 'react';

type Props = {
  quote: string;
  text: string;
  dirty: boolean;
  busy: boolean;
  error: string;
  inputRef: Ref<HTMLTextAreaElement>;
  onChange: (text: string) => void;
  onClose: () => void;
  onSave: () => void;
};

export function SelectionNoteEditor({ quote, text, dirty, busy, error, inputRef, onChange, onClose, onSave }: Props) {
  const errorId = useId();
  return <form className="csa-note-editor" aria-label="选区笔记编辑器" onSubmit={(event) => { event.preventDefault(); onSave(); }}
    onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!busy) onClose(); } }}>
    <blockquote title={quote}>{quote}</blockquote>
    <label>阅读笔记<textarea ref={inputRef} aria-label="阅读笔记" autoFocus value={text} maxLength={2000}
      aria-describedby={error ? errorId : undefined}
      onChange={(event) => onChange(event.target.value)} disabled={busy} /></label>
    {error && <p id={errorId} className="csa-note-error" role="alert">{error}</p>}
    <small>{dirty ? '草稿未保存 · ' : ''}关联上方原文，滚动或切换视图不会丢失。</small>
    <button type="submit" disabled={busy || !text.trim()}>保存笔记</button>
    <button type="button" disabled={busy} onClick={onClose}>取消</button>
  </form>;
}
