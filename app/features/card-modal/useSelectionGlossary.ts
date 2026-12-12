import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { localGlossaryApi, type LocalGlossaryFeedbackOutcome, type LocalGlossaryGloss } from './local-glossary';
import type { CardLookupLanguage } from './selection-actions';

export type GlossarySelection = {
  phrase: string;
  language: CardLookupLanguage | null;
  generationId: number | null;
  contextText: string;
  readingHint: string | null;
};

export function useSelectionGlossary({ phrase, language, generationId, contextText, readingHint }: GlossarySelection) {
  const [choiceIndex, setChoiceIndex] = useState(0);
  const shownRef = useRef(false);
  const queryKey = ['local-glossary', language, phrase, generationId, readingHint, contextText];
  const lookupQuery = useQuery({
    queryKey,
    queryFn: ({ signal }) => localGlossaryApi.lookup({
      text: phrase,
      language: language!,
      generationId,
      reading: readingHint,
      context: contextText,
    }, signal),
    enabled: Boolean(language && phrase),
    retry: false,
    staleTime: 30_000,
  });
  const lookup = lookupQuery.data?.lookup || null;
  const choices: LocalGlossaryGloss[] = lookup?.gloss
    ? [lookup.gloss, ...(lookup.alternatives || [])]
    : [];
  const activeGloss = choices[choiceIndex] || lookup?.gloss || null;

  // Fire-and-forget usage fact. Never blocks the reader and never carries the
  // surrounding sentence — only the selected short term and candidate facts.
  const recordFeedback = useCallback((
    gloss: LocalGlossaryGloss,
    outcome: LocalGlossaryFeedbackOutcome,
    chosenRank: number,
    candidateCount: number,
  ) => {
    if (!language) return;
    void localGlossaryApi.recordFeedback({
      text: phrase,
      language,
      outcome,
      sourceKind: gloss.sourceKind,
      sourceDetail: gloss.sourceDetail,
      confidence: gloss.confidence,
      matchReason: gloss.matchReason,
      senseKey: gloss.senseKey,
      candidateCount,
      chosenRank,
    }).catch(() => {});
  }, [language, phrase]);

  // Count each resolved term once, so repeated re-renders of the same selection
  // do not inflate the lookup totals the DIC-R2 report is derived from.
  useEffect(() => {
    const gloss = lookup?.gloss;
    if (!gloss || !language || shownRef.current) return;
    shownRef.current = true;
    recordFeedback(gloss, 'shown', 0, choices.length);
  }, [lookup, language, choices.length, recordFeedback]);

  function choose(index: number) {
    if (activeGloss && index !== choiceIndex) recordFeedback(activeGloss, 'switched', index, choices.length);
    setChoiceIndex(index);
  }

  function recordCorrection() {
    if (activeGloss) recordFeedback(activeGloss, 'corrected', choiceIndex, choices.length);
  }

  return {
    lookupQuery, choices, choiceIndex, activeGloss, choose, resetChoice: () => setChoiceIndex(0), recordCorrection,
  };
}
