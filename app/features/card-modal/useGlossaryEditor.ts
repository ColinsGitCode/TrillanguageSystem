import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../lib/api/client';
import { localGlossaryApi, type LocalGlossaryGloss, type LocalGlossaryProposal } from './local-glossary';
import type { CardLookupLanguage } from './selection-actions';

type Draft =
  | { kind: 'manual'; language: CardLookupLanguage; text: string; corrected: () => void }
  | { kind: 'edit'; text: string; id: number; version: number }
  | { kind: 'proposal'; text: string; proposal: LocalGlossaryProposal };

type Options = {
  phrase: string;
  language: CardLookupLanguage | null;
  contextLabel: string;
  contextText: string;
  readingHint: string | null;
  readOnly: boolean;
  onToast: (message: string) => void;
  onSaved: () => void;
  restoreFocus: () => void;
};

const savedMessage = {
  manual: '本地释义已保存，以后优先使用',
  edit: '本地释义已更新',
  proposal: 'AI 候选已人工确认并保存',
};

export function useGlossaryEditor({
  phrase, language, contextLabel, contextText, readingHint, readOnly, onToast, onSaved, restoreFocus,
}: Options) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const propose = useMutation({
    mutationFn: (language: CardLookupLanguage) => localGlossaryApi.propose({
      requestKey: crypto.randomUUID(), text: phrase, language,
      contextLabel: [contextLabel, contextText].filter(Boolean).join(' · ').slice(0, 200),
    }),
  });
  const reject = useMutation({ mutationFn: localGlossaryApi.rejectProposal });
  const refresh = () => client.invalidateQueries({ queryKey: ['local-glossary', language, phrase] });
  const save = useMutation({
    mutationFn: async (entry: Draft) => {
      if (entry.kind === 'proposal') return localGlossaryApi.acceptProposal(entry.proposal.id, entry.text);
      if (entry.kind === 'edit') return localGlossaryApi.updateEntry(entry.id, {
        expectedVersion: entry.version, canonicalForm: phrase, zhGloss: entry.text,
      });
      return localGlossaryApi.createEntry({
        language: entry.language, canonicalForm: phrase, zhGloss: entry.text,
        senseKey: readingHint ? `reading:${readingHint}` : 'default',
      });
    },
    // A committed entry affects other contexts even if the original toolbar closed.
    onSuccess: async (_, entry) => {
      if (entry.kind === 'manual') entry.corrected();
      await refresh();
    },
  });
  const busy = propose.isPending || save.isPending || reject.isPending;

  function begin(gloss: LocalGlossaryGloss | null, corrected: () => void) {
    if (readOnly || !language || draft || busy) return;
    // Never resolve the target from a later, possibly reordered, list of candidates.
    if (gloss?.id && gloss.version && ['manual', 'llm-confirmed', 'imported'].includes(gloss.sourceKind)) {
      setDraft({ kind: 'edit', text: gloss.zhGloss, id: gloss.id, version: gloss.version });
    } else {
      setDraft({ kind: 'manual', language, text: gloss?.zhGloss || '', corrected });
    }
  }

  function requestProposal() {
    if (readOnly || !language || draft || busy) return;
    propose.mutate(language, {
      onSuccess: ({ proposal }) => setDraft({ kind: 'proposal', text: proposal.zhGloss, proposal }),
      onError: () => onToast('AI 释义候选生成失败，请稍后重试'),
    });
  }

  function dismiss() {
    setDraft(null);
    restoreFocus();
  }

  function cancel() {
    if (busy) return;
    if (draft?.kind !== 'proposal') return dismiss();
    reject.mutate(draft.proposal.id, {
      onSuccess: dismiss,
      onError: () => onToast('候选取消失败，请重试'),
    });
  }

  function submit() {
    if (readOnly || !language || !draft?.text.trim() || busy) return;
    save.mutate(draft, {
      onSuccess: () => {
        onSaved();
        dismiss();
        onToast(savedMessage[draft.kind]);
      },
      onError: error => {
        if (draft.kind !== 'proposal' && error instanceof ApiError && error.status === 409) {
          void refresh();
          onToast('释义已变化，请重新选择后再试');
          return;
        }
        onToast(draft.kind === 'proposal' ? '候选保存失败，请重试' : '本地释义保存失败，请重试');
      },
    });
  }

  const change = (text: string) => setDraft(current => current ? { ...current, text } : null);
  return { draft, busy, begin, change, requestProposal, submit, cancel, dismiss };
}
