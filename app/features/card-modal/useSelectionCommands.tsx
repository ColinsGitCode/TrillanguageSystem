import { lazy, Suspense, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { knowledgeApi } from '../knowledge/knowledge-api';
import { cardsApi } from '../../lib/cards/cards-api';
import { rememberSubmittedJob } from '../../lib/cards/queue-cache';
import { ApiError } from '../../lib/api/client';
import type { CardSelection, CardType } from '../../lib/cards/types';
import type { CardTextSelection } from './selection';
import type { KnowledgeLookupDraft } from './SelectionKnowledgePanel';
import { inferLookupKind } from './selection-actions';
import { CARD_TYPE_LABEL, lookupErrorMessage } from './card-modal-model';

const DeferredSelectionKnowledgePanel = lazy(async () => {
  const module = await import('./SelectionKnowledgePanel');
  return { default: module.SelectionKnowledgePanel };
});

type Options = {
  libraryCard: CardSelection | null;
  generationId: number | null;
  targetId?: number;
  restoreFocus: () => void;
  showToast: (message: string) => void;
};

type Lookup = {
  draft: KnowledgeLookupDraft;
  sourceContext: Record<string, unknown>;
};

export function useSelectionCommands({ libraryCard, generationId, targetId, restoreFocus, showToast }: Options) {
  const queryClient = useQueryClient();
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const generateMutation = useMutation({
    mutationFn: cardsApi.enqueue,
    onSuccess: async (data, vars) => {
      rememberSubmittedJob(queryClient, data.job);
      await queryClient.invalidateQueries({ queryKey: ['queue'] });
      showToast(`✦ 已加入生成队列 · ${CARD_TYPE_LABEL[vars.cardType]}，完成后按生成日期归档`);
    },
    onError: (error) => {
      const duplicate = error instanceof ApiError && error.status === 409;
      showToast(duplicate ? '该短语已存在或已在生成队列中' : '生成入队失败，请重试');
    },
  });

  function generate(phrase: string, cardType: CardType, onSuccess: () => void) {
    if (!libraryCard || generateMutation.isPending) return;
    generateMutation.mutate({
      phrase, cardType, sourceMode: 'selection',
      sourceContext: {
        surface: 'card-modal', generationId,
        folder: libraryCard.folder, baseFilename: libraryCard.baseName,
      },
    }, { onSuccess });
  }

  const knowledgeMutation = useMutation({
    mutationFn: knowledgeApi.lookup,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['knowledge'] });
    },
  });

  function openLookup({ phrase, language, annotationId, anchor }: CardTextSelection) {
    knowledgeMutation.reset();
    setLookup({
      draft: { phrase, language, kind: inferLookupKind(phrase, language) },
      sourceContext: {
        surface: 'card-modal',
        targetKind: 'generation',
        targetId: targetId ?? null,
        annotationId,
        quoteExact: anchor?.textQuote.exact || phrase,
        positionStart: anchor?.textPosition.start ?? null,
        positionEnd: anchor?.textPosition.end ?? null,
      },
    });
  }

  function resetLookup() {
    setLookup(null);
    knowledgeMutation.reset();
  }

  function closeLookup() {
    resetLookup();
    restoreFocus();
  }

  function submitLookup() {
    if (!lookup?.draft.language || knowledgeMutation.isPending) return;
    knowledgeMutation.mutate({
      eventKey: `card-lookup:${crypto.randomUUID()}`,
      inputText: lookup.draft.phrase,
      language: lookup.draft.language,
      kindHint: lookup.draft.kind,
      timeZone: 'Asia/Tokyo',
      sourceContext: lookup.sourceContext,
    });
  }

  const panel = lookup && (
    <Suspense fallback={<div className="card-knowledge-loading" role="status">正在载入知识查询…</div>}>
      <DeferredSelectionKnowledgePanel
        draft={lookup.draft}
        result={knowledgeMutation.data?.lookup || null}
        error={knowledgeMutation.isError ? lookupErrorMessage(knowledgeMutation.error) : ''}
        pending={knowledgeMutation.isPending}
        onChange={draft => {
          knowledgeMutation.reset();
          setLookup({ ...lookup, draft });
        }}
        onSubmit={submitLookup}
        onClose={closeLookup}
      />
    </Suspense>
  );

  return { panel, hasLookup: Boolean(lookup), openLookup, closeLookup, resetLookup, generate, generating: generateMutation.isPending };
}
