import { useQuery } from '@tanstack/react-query';
import { cardsApi } from '../../lib/cards/cards-api';
import type { CardType } from '../../lib/cards/types';

/**
 * Card Reader v3: the read-only shadow comparison runs when the server enables
 * it, and the v3 document is fetched only for a server-listed trilingual card.
 * The caller falls back to the v2 renderer whenever there is no canary document.
 */
export function useCardReaderCanary(generationId: number | null, cardType: CardType | undefined) {
  const cardReaderShadowConfig = useQuery({
    queryKey: ['card-reader-shadow', 'config'],
    queryFn: cardsApi.cardReaderShadowConfig,
    enabled: Boolean(generationId),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  useQuery({
    queryKey: ['card-reader-shadow', generationId],
    queryFn: () => cardsApi.cardReaderShadow(Number(generationId)),
    enabled: Boolean(generationId) && cardReaderShadowConfig.data?.enabled === true,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const canaryEligible = Boolean(
    generationId
    && cardType === 'trilingual'
    && cardReaderShadowConfig.data?.canaryEnabled
    && cardReaderShadowConfig.data.canaryGenerationIds.includes(Number(generationId))
  );
  const cardReaderCanary = useQuery({
    queryKey: ['card-reader-canary', generationId],
    queryFn: () => cardsApi.cardReaderCanary(Number(generationId)),
    enabled: canaryEligible,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  return cardReaderCanary;
}
