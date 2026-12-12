import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { DialogSurface } from '../../components/overlays';
import { cardsApi } from '../../lib/cards/cards-api';
import type { CardSelection, GenerationRecord } from '../../lib/cards/types';

type Target = { identity: string; selection: CardSelection; record: GenerationRecord | null };
type Options = {
  identity: string;
  libraryCard: CardSelection | null;
  record: GenerationRecord | null;
  readOnly: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onDeleted: () => void;
};

export function useCardDeletion({ identity, libraryCard, record, readOnly, triggerRef, onDeleted }: Options) {
  const client = useQueryClient();
  const [target, setTarget] = useState<Target | null>(null);
  const submitting = useRef(false);
  const { mutate, reset, isPending, isError } = useMutation({
    mutationFn: (card: Target) => cardsApi.deleteRecord(card.record, card.selection),
    onSuccess: async () => {
      // An older card can also be displayed in today's virtual archive.
      const lists = [
        ['folders'], ['files'], ['history'], ['card-engagement', 'today'], ['composer-duplicates'], ['learning'],
      ];
      await Promise.all(lists.map(queryKey => client.invalidateQueries({ queryKey })));
    },
  });

  // A reused reader must not close on completion of a previous card's request.
  useLayoutEffect(() => {
    if (!target || (target.identity === identity && !readOnly)) return;
    submitting.current = false;
    setTarget(null);
    reset();
  }, [identity, readOnly, reset, target]);

  const requestDelete = () => {
    if (!libraryCard || readOnly || target) return;
    setTarget({ identity, selection: libraryCard, record });
  };
  const confirm = () => {
    if (!target || readOnly || submitting.current) return;
    // A second activation or a native cancel can arrive before the busy render.
    submitting.current = true;
    mutate(target, {
      onSuccess: onDeleted,
      onSettled: () => { submitting.current = false; },
    });
  };
  const dismiss = () => {
    if (submitting.current) return;
    reset();
    setTarget(null);
    window.requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
  };

  const panel = target && !readOnly && (
    <DialogSurface role="alertdialog" ariaLabel="确认删除卡片" size="small" className="card-delete-confirm"
      busy={isPending} onClose={dismiss} restoreFocus={false} lockBodyScroll={false}>
      <strong>删除此学习卡片？</strong>
      <p>卡片、音频和关联记录都会被删除。</p>
      {isError && <p className="form-error" role="alert">删除失败，请重试。</p>}
      <div>
        <button type="button" data-dialog-initial-focus disabled={isPending} onClick={dismiss}>取消</button>
        <button className="danger-button" type="button" disabled={isPending} onClick={confirm}>
          {isPending ? '删除中…' : '确认删除'}
        </button>
      </div>
    </DialogSurface>
  );
  return { requestDelete, isOpen: Boolean(target), dismiss: target ? dismiss : null, panel };
}
