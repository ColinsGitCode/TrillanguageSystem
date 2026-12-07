// How this reader prefers to see cards (readings on or off per card kind, course
// translations covered), kept in this browser's localStorage.

const READINGS_STORAGE_KEY = 'three-lans:card-show-readings';
const LEGACY_READINGS_STORAGE_KEY = 'three-lans:card-show-readings:legacy';
// Course cards keep their own view choices: kana start on (a course is for learning to read
// the sentence), and the example translations can be covered for a self-test.
const LESSON_READINGS_STORAGE_KEY = 'three-lans:lesson-card-show-readings';
export const LESSON_HIDE_ZH_STORAGE_KEY = 'three-lans:lesson-card-hide-zh';
const LESSON_MASK_MODE_STORAGE_KEY = 'three-lans:lesson-card-mask-mode';
export type LessonMaskMode = 'off' | 'zh' | 'ja';
// Cards generated before 2026-08 carry inline <ruby> in their Markdown and were
// always read with furigana above the kanji, so for them the layer starts on.
// Newer cards have no inline readings and start off. Each kind keeps its own
// choice, so turning one off does not change how the other opens.
export const LEGACY_RUBY_PATTERN = /<ruby[\s>]/iu;

export type ReadingsPreference = { current: boolean; legacy: boolean; lesson: boolean };
export const DEFAULT_READINGS: ReadingsPreference = { current: false, legacy: true, lesson: true };
export const READINGS_KEYS: Record<keyof ReadingsPreference, string> = {
  current: READINGS_STORAGE_KEY, legacy: LEGACY_READINGS_STORAGE_KEY, lesson: LESSON_READINGS_STORAGE_KEY,
};

// A per-reader view preference, so it survives card changes and reloads. Any
// storage failure (private window, blocked site data) simply means the default
// applies; it must never keep the card from rendering.
export function readStoredFlag(key: string, fallback: boolean) {
  try {
    const value = window.localStorage.getItem(key);
    return value === null ? fallback : value === '1';
  } catch {
    return fallback;
  }
}

export function readStoredShowReadings(): ReadingsPreference {
  return {
    current: readStoredFlag(READINGS_STORAGE_KEY, DEFAULT_READINGS.current),
    legacy: readStoredFlag(LEGACY_READINGS_STORAGE_KEY, DEFAULT_READINGS.legacy),
    lesson: readStoredFlag(LESSON_READINGS_STORAGE_KEY, DEFAULT_READINGS.lesson),
  };
}

export function storeFlag(key: string, next: boolean) {
  try {
    window.localStorage.setItem(key, next ? '1' : '0');
  } catch {
    // A reader who cannot persist the preference still gets it this session.
  }
}

export function readStoredLessonMaskMode(): LessonMaskMode {
  try {
    const mode = window.localStorage.getItem(LESSON_MASK_MODE_STORAGE_KEY);
    if (mode === 'off' || mode === 'zh' || mode === 'ja') return mode;
    return readStoredFlag(LESSON_HIDE_ZH_STORAGE_KEY, false) ? 'zh' : 'off';
  } catch {
    return 'off';
  }
}

export function storeLessonMaskMode(mode: LessonMaskMode) {
  try {
    window.localStorage.setItem(LESSON_MASK_MODE_STORAGE_KEY, mode);
    window.localStorage.setItem(LESSON_HIDE_ZH_STORAGE_KEY, mode === 'zh' ? '1' : '0');
  } catch {
    // Session state still applies when localStorage is unavailable.
  }
}
