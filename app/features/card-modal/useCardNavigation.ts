import { useRef } from 'react';
import type { CardModalNavigation, LessonSource } from '../../lib/cards/types';
import { useCardControls, type CardControls } from './useCardControls';

type Options = {
  identity: string;
  lesson: LessonSource | null;
  navigation?: CardModalNavigation;
  scrollRoot: HTMLDivElement | null;
  shortcuts: Omit<CardControls, 'previous' | 'next'>;
  active: boolean;
  blocked: boolean;
  hasDraft: boolean;
  hasSelection: boolean;
  prepareNavigation: () => boolean;
  stopPlayback: () => void;
  clearSelection: () => void;
  resetLibraryMask: () => void;
};

export function useCardNavigation({
  identity, lesson, navigation, scrollRoot, shortcuts, active, blocked, hasDraft, hasSelection,
  prepareNavigation, stopPlayback, clearSelection, resetLibraryMask,
}: Options) {
  const previous = useRef<HTMLElement>(null);
  const next = useRef<HTMLElement>(null);
  // Gestures activate the actual link or button. No second route builder or bypass for notes.
  const disabled = !scrollRoot || !active || blocked || hasDraft || hasSelection || Boolean(lesson && !lesson.slug);
  useCardControls({
    ...shortcuts,
    previous: (lesson ? lesson.prev : navigation?.onPrev) ? () => previous.current?.click() : undefined,
    next: (lesson ? lesson.next : navigation?.onNext) ? () => next.current?.click() : undefined,
  }, disabled);

  const { position, total } = lesson ?? navigation ?? {};
  if (!active || !position || !total || (lesson && !lesson.slug)) return null;
  const switchCard = (go: () => void) => {
    if (blocked || !prepareNavigation()) return;
    stopPlayback();
    clearSelection();
    resetLibraryMask();
    if (scrollRoot) scrollRoot.scrollTop = 0;
    go();
  };
  return { previous, next, navigation, lesson, position, total, switchCard, disabled, scrollRoot, identity };
}
