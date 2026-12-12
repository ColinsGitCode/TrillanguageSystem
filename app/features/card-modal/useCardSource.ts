import { useMemo } from 'react';
import { skipToken, useQuery } from '@tanstack/react-query';
import { cardsApi } from '../../lib/cards/cards-api';
import type { ReaderSelection } from '../../lib/cards/types';
import { extractGrammarSummary, extractScenarioOutline, extractTrilingualSummary } from '../../lib/cards/card-layout.mjs';
import { extractMarkdownTitle } from '../../lib/cards/markdown';
import { LEGACY_RUBY_PATTERN, type ReadingsPreference } from './card-view-preferences';

export function useCardSource(selection: ReaderSelection, requestedReadOnly: boolean) {
  const libraryCard = selection.cardType === 'lesson' ? null : selection;
  const lesson = selection.cardType === 'lesson' ? selection.lesson : null;
  // The lesson route already loaded the revision, including its verified audio map.
  const query = useQuery({
    queryKey: libraryCard ? ['card', libraryCard.folder, libraryCard.baseName] : ['card', 'no-library-source'],
    queryFn: libraryCard ? () => cardsApi.card(libraryCard) : skipToken,
  });
  const markdown = lesson ? lesson.markdown : query.data?.markdown;
  const record = libraryCard ? query.data?.record ?? null : null;
  const readingsKind: keyof ReadingsPreference = lesson ? 'lesson' : LEGACY_RUBY_PATTERN.test(markdown || '') ? 'legacy' : 'current';
  const displayTitle = extractMarkdownTitle(markdown || '', selection.title);
  const cut = lesson ? displayTitle.search(/[：:]/) : -1;
  const aids = useMemo(() => {
    const text = markdown || '';
    return {
      summary: selection.cardType === 'trilingual' ? extractTrilingualSummary(text) : null,
      grammarSummary: selection.cardType === 'grammar_ja' || selection.cardType === 'lesson' ? extractGrammarSummary(text) : null,
      outline: selection.cardType === 'scenario_phrase' ? extractScenarioOutline(text) : [],
    };
  }, [markdown, selection.cardType]);

  return {
    ...aids, displayTitle, lesson, libraryCard, markdown, record, readingsKind,
    lessonTitleMain: cut > 0 ? displayTitle.slice(0, cut).trim() : displayTitle,
    lessonTitleSub: cut > 0 ? displayTitle.slice(cut + 1).trim() : '',
    identity: JSON.stringify([selection.folder, selection.baseName, lesson?.digest]),
    readOnly: requestedReadOnly || Boolean(lesson),
    generationId: record?.id || libraryCard?.generationId || null,
    loading: Boolean(libraryCard && query.isLoading),
    failed: Boolean(libraryCard && query.isError),
    audioUrl: (key: string) => lesson
      ? (Object.hasOwn(lesson.audio, key) ? lesson.audio[key] : undefined)
      : `/api/folders/${encodeURIComponent(selection.folder)}/files/${encodeURIComponent(key)}`,
  };
}
