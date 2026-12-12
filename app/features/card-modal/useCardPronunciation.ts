import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../lib/api/client';
import { cardsApi } from '../../lib/cards/cards-api';
import { languageMetadataApi } from '../../lib/pronunciation/language-metadata';
import { reportPronunciationTelemetry } from '../../lib/pronunciation/pronunciation-telemetry';

type Pronunciation = Awaited<ReturnType<typeof cardsApi.pronunciation>>;
type OriginEdit = { proposalId: number; decision: 'accept' | 'reject' }
  | Parameters<typeof languageMetadataApi.correct>[0];

const pronunciationKey = (id: number | null) => ['pronunciation', 'generation', id] as const;

export function useCardPronunciation(generationId: number | null) {
  return useQuery({
    queryKey: pronunciationKey(generationId),
    queryFn: () => cardsApi.pronunciation('generation', Number(generationId)),
    enabled: Boolean(generationId),
    retry: false,
  });
}

// Cache updates outlive a closed editor. UI callbacks belong to mutate() on that editor only.
export function useReadingCorrection() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: cardsApi.correctPronunciation,
    onMutate: () => {
      reportPronunciationTelemetry({ eventType: 'action', uiSurface: 'card-modal', action: 'correction', outcome: 'started' });
    },
    onSuccess: ({ document, tokens }, { targetId }) => {
      client.setQueryData<Pronunciation>(pronunciationKey(targetId), current => {
        if (!current || current.document.id !== document.id
          || current.document.sourceContentHash !== document.sourceContentHash
          || current.document.revision > document.revision) return undefined;
        return { ...current, document, tokens };
      });
      reportPronunciationTelemetry({ eventType: 'action', uiSurface: 'card-modal', action: 'correction', outcome: 'success' });
    },
    onError: error => {
      reportPronunciationTelemetry({
        eventType: 'action', uiSurface: 'card-modal', action: 'correction',
        outcome: error instanceof ApiError && error.status === 409 ? 'stale' : 'error',
        errorCode: 'PRONUNCIATION_CORRECTION_FAILED', statusCode: error instanceof ApiError ? error.status : 500,
      });
    },
  });
}

export function useOriginEdit(generationId: number | null) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (edit: OriginEdit) => 'proposalId' in edit
      ? languageMetadataApi.decide(edit.proposalId, edit.decision)
      : languageMetadataApi.correct(edit),
    onSuccess: () => {
      // The server resolves precedence between manual corrections and dictionary evidence.
      void client.invalidateQueries({ queryKey: pronunciationKey(generationId), exact: true });
    },
  });
}
