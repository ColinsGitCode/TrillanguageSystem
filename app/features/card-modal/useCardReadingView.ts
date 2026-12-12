import { useState, type MouseEvent, type RefObject } from 'react';
import {
  DEFAULT_READINGS,
  READINGS_KEYS,
  readStoredLessonMaskMode,
  readStoredShowReadings,
  storeFlag,
  storeLessonMaskMode,
  type LessonMaskMode,
  type ReadingsPreference,
} from './card-view-preferences';

const libraryLines = {
  zh: [
    '.card-summary-cell.lang-zh > p',
    'li[data-card-field="zh"] > .card-field-body',
    'h2[data-section-lang="zh"] + ul > li > .card-field-body',
  ].join(', '),
  ja: [
    '.card-summary-cell.lang-ja > p',
    'li[data-card-field="ja"] > .card-field-body',
    'h2[data-section-lang="ja"] + ul > li[data-card-field="translation"] > .card-field-body',
    'h2[data-section-lang="ja"] + ul > li[data-card-field="example"] > .card-field-body',
  ].join(', '),
};
const lessonLines = { zh: '.lesson-card-zh', ja: '.lesson-card-ja' };
const nextMask = { off: 'zh', zh: 'ja', ja: 'off' } as const;

export function useCardReadingView(readingsKind: keyof ReadingsPreference, root: RefObject<HTMLDivElement | null>) {
  const isLesson = readingsKind === 'lesson';
  const [readingsPreference, setReadingsPreference] = useState<ReadingsPreference>(
    () => (typeof window === 'undefined' ? DEFAULT_READINGS : readStoredShowReadings())
  );
  const showReadings = readingsPreference[readingsKind];
  const toggleReadings = () => {
    const next = !showReadings;
    setReadingsPreference((current) => ({ ...current, [readingsKind]: next }));
    storeFlag(READINGS_KEYS[readingsKind], next);
  };

  // Lesson readers remount per sentence. Only their mask preference survives navigation.
  const [maskMode, setMaskMode] = useState<LessonMaskMode>(() =>
    isLesson && typeof window !== 'undefined' ? readStoredLessonMaskMode() : 'off'
  );

  function changeMask(mode: LessonMaskMode) {
    if (mode === maskMode) return;
    // Paging may reuse a summary's DOM nodes even though the underlying card changed.
    root.current?.querySelectorAll('.is-revealed').forEach(line => line.classList.remove('is-revealed'));
    setMaskMode(mode);
    if (isLesson) storeLessonMaskMode(mode);
  }

  function revealLine(event: MouseEvent<HTMLElement>) {
    if (maskMode === 'off' || window.getSelection()?.isCollapsed === false) return;
    const target = event.target;
    if (!(target instanceof Element) || target.closest('button, a')) return;
    const selector = (isLesson ? lessonLines : libraryLines)[maskMode];
    target.closest(selector)?.classList.toggle('is-revealed');
  }

  return {
    showReadings, toggleReadings, maskMode,
    cycleMask: () => changeMask(nextMask[maskMode]),
    resetLibraryMask: () => { if (!isLesson) changeMask('off'); },
    attributes: {
      'data-hide-lesson-readings': isLesson && !showReadings || undefined,
      'data-hide-lesson-zh': isLesson && maskMode === 'zh' || undefined,
      'data-hide-lesson-ja': isLesson && maskMode === 'ja' || undefined,
      'data-hide-card-zh': !isLesson && maskMode === 'zh' || undefined,
      'data-hide-card-ja': !isLesson && maskMode === 'ja' || undefined,
      onClick: maskMode === 'off' ? undefined : revealLine,
    },
  };
}
