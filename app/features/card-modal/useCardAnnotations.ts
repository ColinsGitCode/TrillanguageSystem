import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../../lib/api/client';
import { applyAnnotations, type CardAnnotationSelector } from '../../lib/annotations/annotation-render.mjs';
import { cardsApi, type AnnotationColor, type AnnotationTarget, type CardAnnotation } from '../../lib/cards/cards-api';
import { renderCardMarkdown } from '../../lib/cards/markdown';
import type { ReaderSelection } from '../../lib/cards/types';
import { COLOR_LABEL } from './card-modal-model';

type Options = {
  selection: ReaderSelection;
  identity: string;
  markdown?: string;
  targetId?: number;
  readOnly: boolean;
  showToast: (message: string) => void;
};

export type NoteBinding = {
  annotationId: string | null;
  quote: string;
  initialText: string;
  save: (text: string) => Promise<'saved' | 'conflict' | 'failed'>;
};

type Source = { identity: string; targetId?: number; html: string };
type Snapshot = { source: Source; target: AnnotationTarget | null; annotations: CardAnnotation[] };
const empty: CardAnnotation[] = [];

function decorate(html: string, annotations: CardAnnotation[]) {
  if (!annotations.length) return html;
  const wrapper = document.createElement('div');
  wrapper.innerHTML = html;
  applyAnnotations(wrapper, annotations);
  return wrapper.firstElementChild?.outerHTML || html;
}

export function useCardAnnotations({ selection, identity, markdown, targetId, readOnly, showToast }: Options) {
  const { cardType, folder } = selection;
  // Paging reuses the reader. Even A -> B -> A must reject results from the first visit to A.
  const source = useMemo(() => ({
    identity, targetId,
    html: markdown ? renderCardMarkdown(markdown, cardType, folder, { readingLayout: true }) : '',
  }), [identity, targetId, markdown, cardType, folder]);
  const active = useRef<Source | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [saving, setSaving] = useState<Source | null>(null);
  const current = snapshot?.source === source ? snapshot : null;
  const annotations = current?.annotations ?? empty;
  const renderedHtml = useMemo(() => decorate(source.html, annotations), [source, annotations]);
  const annotationMode = current?.target ? 'annotations' : targetId && !current ? 'pending' : 'unavailable';

  useEffect(() => {
    if (!source.targetId || !source.html) return;
    active.current = source;
    let cancelled = false;
    cardsApi.annotations('generation', source.targetId).then(({ target, annotations }) => {
      if (!cancelled) setSnapshot({ source, target, annotations });
    }).catch(() => {
      if (!cancelled) setSnapshot({ source, target: null, annotations: [] });
    });
    return () => { cancelled = true; active.current = null; };
  }, [source]);

  const update = (change: (items: CardAnnotation[]) => CardAnnotation[]) => {
    setSnapshot(latest => latest?.source === source ? { ...latest, annotations: change(latest.annotations) } : latest);
  };
  const mergeAnnotation = (saved: CardAnnotation) => {
    update(items => items.some(item => item.id === saved.id)
      ? items.map(item => item.id === saved.id ? saved : item)
      : [...items, saved]);
  };

  async function write(operation: () => Promise<void>, messages: { success: string; failure: string; conflict: string }) {
    if (readOnly || active.current !== source || saving === source) return false;
    setSaving(source);
    try {
      await operation();
      if (active.current !== source) return false;
      showToast(messages.success);
      return true;
    } catch (error) {
      if (active.current === source) {
        showToast(error instanceof ApiError && error.status === 409 ? messages.conflict : messages.failure);
      }
      return false;
    } finally {
      setSaving(pending => pending === source ? null : pending);
    }
  }

  function bindNote(selector: CardAnnotationSelector | null, id: string | null): NoteBinding | null {
    const target = current?.target;
    if (readOnly || !target || !selector) return null;
    const existing = annotations.find(item => item.id === id);
    if (id && !existing) return null;
    // Freeze the original selector and version. Never rebase a draft on the newest snapshot.
    return {
      annotationId: id,
      quote: selector.textQuote.exact,
      initialText: existing?.noteText || '',
      async save(text) {
        if (active.current !== source) return 'conflict';
        try {
          const { annotation } = existing
            ? await cardsApi.updateAnnotation(existing.id, { expectedVersion: existing.version, noteText: text })
            : await cardsApi.createAnnotation({
              id: crypto.randomUUID(), targetKind: 'generation', targetId: target.targetId,
              expectedTargetRevision: target.targetRevision, selector, annotationKind: 'note',
              color: 'yellow', noteText: text,
            });
          if (active.current !== source) return 'conflict';
          mergeAnnotation(annotation);
          return 'saved';
        } catch (error) {
          return error instanceof ApiError && error.status === 409 ? 'conflict' : 'failed';
        }
      },
    };
  }

  async function saveHighlight(id: string | null, selector: CardAnnotationSelector | null, color: AnnotationColor) {
    const target = current?.target;
    if (!target || !selector) return false;
    const existing = annotations.find(item => item.id === id);
    if (id && !existing) return false;
    return write(async () => {
      const { annotation } = existing
        ? await cardsApi.updateAnnotation(existing.id, { expectedVersion: existing.version, color })
        : await cardsApi.createAnnotation({
          id: crypto.randomUUID(), targetKind: 'generation', targetId: target.targetId,
          expectedTargetRevision: target.targetRevision, selector, annotationKind: 'highlight', color,
        });
      mergeAnnotation(annotation);
    }, {
      success: existing ? '已改为' + COLOR_LABEL[color] : COLOR_LABEL[color] + '已保存',
      failure: '标记保存失败，请重试',
      conflict: '卡片内容或标记已变化，请重新选择',
    });
  }

  async function removeHighlight(id: string) {
    const item = annotations.find(annotation => annotation.id === id);
    if (!item) return false;
    return write(async () => {
      await cardsApi.deleteAnnotation(item.id, item.version);
      update(items => items.filter(entry => entry.id !== id));
    }, {
      success: '标记已取消',
      failure: '取消标记失败，请重试',
      conflict: '标记已在其它页面变化，请重新打开卡片',
    });
  }

  return {
    renderedHtml, annotations, annotationMode, isSavingAnnotation: saving === source,
    saveHighlight, removeHighlight, bindNote,
  };
}
