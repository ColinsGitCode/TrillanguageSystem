import { Link, useBlocker, useNavigate } from 'react-router';
import { useOverlayScope } from '../../components/overlays/OverlayScope';
import { useSelectionHighlight } from './useSelectionHighlight';
import { useToolbarNavigation } from './useToolbarNavigation';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Eraser,
  Highlighter,
  EyeOff,
  Languages,
  Play,
  X,
} from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { knowledgeApi } from '../knowledge/knowledge-api';
import { factoryApi } from '../factory/factory-api';
import { PracticeEntry } from '../practice/PracticeEntry';
import { rememberSubmittedJob } from '../factory/queue-cache';
import type {
  AnnotationColor,
  AnnotationTarget,
  CardAnnotation,
} from '../factory/factory-api';
import type { CardSelection, CardType } from '../factory/types';
import { ApiError } from '../../lib/api/client';
import { DialogSurface } from '../../components/overlays';
import { isolateDialogBackground } from '../../components/overlays/focus-management';
import { useExclusiveAudio } from '../../lib/audio/exclusive-audio';
import { markUiInteractionEnd } from '../../lib/performance';
import { createAnchor, resolveAnchor } from './annotation-anchor.mjs';
import { applyAnnotations } from './annotation-render.mjs';
import type { CardAnnotationSelector } from './annotation-render.mjs';
import {
  buildSelectionCandidate,
  buildWordRangeAtPoint,
  selectionRangeContainsPoint,
} from './selection';
import {
  extractMarkdownTitle,
  renderCardMarkdown,
} from './markdown';
import { extractGrammarSummary, extractScenarioOutline, extractTrilingualSummary } from './card-layout.mjs';
import { CardMoreMenu } from './CardMoreMenu';
import {
  inferLookupKind,
  inferLookupLanguage,
  isKeyboardSelectionKey,
} from './selection-actions';
import type {
  KnowledgeLookupDraft,
} from './SelectionKnowledgePanel';
import {
  pronunciationTokenForRange,
  rangeIntersectsPronunciationToken,
  selectPronunciationToken,
} from './pronunciation-overlay';
import type { PronunciationToken } from './pronunciation-overlay';
import type { NoteDraft } from './SelectionNoteEditor';
import type { CardLookupLanguage } from './selection-actions';
import '../../styles/card-modal.css';

const DeferredSelectionMoreActions = lazy(() => import('./SelectionExtraControls').then((m) => ({ default: m.SelectionMoreActions })));
const DeferredSelectionScopeControls = lazy(() => import('./SelectionExtraControls').then((m) => ({ default: m.SelectionScopeControls })));
const DeferredSelectionHighlightAction = lazy(() => import('./SelectionMenuActions').then((m) => ({ default: m.SelectionHighlightAction })));
const DeferredSelectionGenerateAction = lazy(() => import('./SelectionMenuActions').then((m) => ({ default: m.SelectionGenerateAction })));
const DeferredSelectionNoteEditor = lazy(async () => {
  const module = await import('./SelectionNoteEditor');
  return { default: module.SelectionNoteEditor };
});
const DeferredIntelPanel = lazy(async () => {
  const module = await import('./IntelPanel');
  return { default: module.IntelPanel };
});
const DeferredSelectionKnowledgePanel = lazy(async () => {
  const module = await import('./SelectionKnowledgePanel');
  return { default: module.SelectionKnowledgePanel };
});
const DeferredSelectionTtsControls = lazy(async () => {
  const module = await import('./SelectionTtsControls');
  return { default: module.SelectionTtsControls };
});
const DeferredSelectionGlossaryInline = lazy(async () => {
  const module = await import('./SelectionGlossaryInline');
  return { default: module.SelectionGlossaryInline };
});
const DeferredManualTagBar = lazy(async () => {
  const module = await import('../manual-tags/ManualTagBar');
  return { default: module.ManualTagBar };
});
const DeferredCardOpenRecorder = lazy(async () => {
  const module = await import('./CardEngagementMeta');
  return { default: module.CardOpenRecorder };
});
const DeferredCardEngagementSummary = lazy(async () => {
  const module = await import('./CardEngagementMeta');
  return { default: module.CardEngagementSummary };
});
const DeferredCardSummaryStrip = lazy(async () => {
  const module = await import('./CardReadingAids');
  return { default: module.CardSummaryStrip };
});
const DeferredGrammarSummaryStrip = lazy(async () => {
  const module = await import('./CardReadingAids');
  return { default: module.GrammarSummaryStrip };
});
const DeferredScenarioOutline = lazy(async () => {
  const module = await import('./CardReadingAids');
  return { default: module.ScenarioOutline };
});
const DeferredPronunciationCardContent = lazy(async () => {
  const module = await import('./PronunciationCardContent');
  return { default: module.PronunciationCardContent };
});

type Props = {
  selection: CardSelection;
  readOnly?: boolean;
  onClose: () => void;
  restoreFocusTo?: HTMLElement | null;
};

const CARD_TYPE_LABEL: Record<CardType, string> = {
  trilingual: '三语卡',
  grammar_ja: '语法卡',
  scenario_phrase: '场景卡',
};
const SELECTION_CARD_TYPES: CardType[] = ['trilingual', 'grammar_ja', 'scenario_phrase'];
type LessonSource = NonNullable<CardSelection['lessonSource']>;

/** "熱が出ました：发烧了" → ["熱が出ました", "发烧了"], so a phone can put the Chinese on its own line. */
function splitLessonTitle(title: string): [string, string] {
  const at = title.indexOf('：');
  return at > 0 ? [title.slice(0, at), title.slice(at + 1)] : [title, ''];
}

const lessonCardHref = (slug: string, id: string) => '/lesson-card/' + encodeURIComponent(slug) + '/' + encodeURIComponent(id);

/**
 * Paging through one lesson's cards: a bar below the scrolling card, so it is always in reach,
 * and the arrow keys when focus is not in a control that uses them.
 */
function LessonCardPager({ lesson }: { lesson: LessonSource }) {
  const navigate = useNavigate();
  const slug = lesson.slug || '';
  const prevId = lesson.prev?.id;
  const nextId = lesson.next?.id;
  useEffect(() => {
    if (!slug) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const to = event.key === 'ArrowLeft' ? prevId : event.key === 'ArrowRight' ? nextId : undefined;
      if (!to) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="tablist"], [role="menu"], [role="slider"], [role="toolbar"], .card-selection-toolbar, .note-exit-confirm')) return;
      if (window.getSelection()?.isCollapsed === false) return;
      event.preventDefault();
      navigate(lessonCardHref(slug, to), { replace: true });
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [navigate, slug, prevId, nextId]);
  if (!slug || !lesson.position || !lesson.total) return null;
  return (
    <div className="lesson-card-pagerbar">
      <nav className="lesson-card-pager" aria-label="本课学习卡">
        {lesson.prev
          ? <Link replace discover="none" to={lessonCardHref(slug, lesson.prev.id)} aria-label={`上一句：${lesson.prev.title}`}><ChevronLeft aria-hidden="true" />上一句</Link>
          : <span className="is-edge">已是第一句</span>}
        <span className="lesson-card-position">第 {lesson.position} / {lesson.total} 句</span>
        {lesson.next
          ? <Link replace discover="none" to={lessonCardHref(slug, lesson.next.id)} aria-label={`下一句：${lesson.next.title}`}>下一句<ChevronRight aria-hidden="true" /></Link>
          : <span className="is-edge">已是最后一句</span>}
      </nav>
    </div>
  );
}

/** The card's own sentence, first: Japanese, kana, normal and slow playback, then the Chinese. */
function LessonCardLead({ lead, onClick }: { lead: NonNullable<LessonSource['lead']>; onClick: (event: React.MouseEvent<HTMLDivElement>) => void }) {
  return (
    <div className="lesson-card-lead" role="group" aria-label="这一句" onClick={onClick}>
      <p className="lesson-lead-ja" lang="ja">{lead.ja}</p>
      <p className="lesson-card-kana lesson-lead-kana" lang="ja">{lead.reading}</p>
      <div className="lesson-lead-audio">
        <button type="button" className="audio-btn" data-src={lead.normal} aria-label="这一句：正常朗读"><Play aria-hidden="true" />正常</button>
        <button type="button" className="audio-btn" data-src={lead.slow} aria-label="这一句：慢速朗读"><Play aria-hidden="true" />慢速</button>
      </div>
      <p className="lesson-card-zh lesson-lead-zh">{lead.zh}</p>
    </div>
  );
}
const HIGHLIGHT_COLORS: Array<{
  value: AnnotationColor;
  label: string;
}> = [
  { value: 'red', label: '红色重点' },
  { value: 'yellow', label: '黄色提示' },
  { value: 'green', label: '绿色掌握' },
  { value: 'blue', label: '蓝色补充' },
];
const COLOR_LABEL = Object.fromEntries(
  HIGHLIGHT_COLORS.map((item) => [item.value, item.label])
) as Record<AnnotationColor, string>;

type SelectionToolbarState = {
  top: number;
  left: number;
  anchorLeft: number;
  anchorTop: number;
  anchorBottom: number;
  placeBelow: boolean;
  phrase: string;
  rawText: string;
  annotationId: string | null;
  language: CardLookupLanguage | null;
  pronunciationToken: PronunciationToken | null;
  contextText: string;
};

const READINGS_STORAGE_KEY = 'three-lans:card-show-readings';
const LEGACY_READINGS_STORAGE_KEY = 'three-lans:card-show-readings:legacy';
// Course cards keep their own view choices: kana start on (a course is for learning to read
// the sentence), and the example translations can be covered for a self-test.
const LESSON_READINGS_STORAGE_KEY = 'three-lans:lesson-card-show-readings';
const LESSON_HIDE_ZH_STORAGE_KEY = 'three-lans:lesson-card-hide-zh';
// Cards generated before 2026-08 carry inline <ruby> in their Markdown and were
// always read with furigana above the kanji, so for them the layer starts on.
// Newer cards have no inline readings and start off. Each kind keeps its own
// choice, so turning one off does not change how the other opens.
const LEGACY_RUBY_PATTERN = /<ruby[\s>]/iu;

type ReadingsPreference = { current: boolean; legacy: boolean; lesson: boolean };
const DEFAULT_READINGS: ReadingsPreference = { current: false, legacy: true, lesson: true };
const READINGS_KEYS: Record<keyof ReadingsPreference, string> = {
  current: READINGS_STORAGE_KEY, legacy: LEGACY_READINGS_STORAGE_KEY, lesson: LESSON_READINGS_STORAGE_KEY,
};

// A per-reader view preference, so it survives card changes and reloads. Any
// storage failure (private window, blocked site data) simply means the default
// applies; it must never keep the card from rendering.
function readStoredFlag(key: string, fallback: boolean) {
  try {
    const value = window.localStorage.getItem(key);
    return value === null ? fallback : value === '1';
  } catch {
    return fallback;
  }
}

function readStoredShowReadings(): ReadingsPreference {
  return {
    current: readStoredFlag(READINGS_STORAGE_KEY, DEFAULT_READINGS.current),
    legacy: readStoredFlag(LEGACY_READINGS_STORAGE_KEY, DEFAULT_READINGS.legacy),
    lesson: readStoredFlag(LESSON_READINGS_STORAGE_KEY, DEFAULT_READINGS.lesson),
  };
}

function storeFlag(key: string, next: boolean) {
  try {
    window.localStorage.setItem(key, next ? '1' : '0');
  } catch {
    // A reader who cannot persist the preference still gets it this session.
  }
}

function lookupErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return '知识点查询失败，请重试。';
  const payload = error.payload as { code?: string } | null;
  if (error.status === 404 || payload?.code === 'KG_FEATURE_DISABLED') {
    return '知识点功能当前未启用。';
  }
  if (error.status === 400) {
    return '选区内容与所选语言不匹配，请重新确认语言或知识类型。';
  }
  if (error.status === 409) return '这次查询与已有记录冲突，请重新发起。';
  return '知识点查询失败，请重试。';
}

export function CardModal({
  selection,
  readOnly = false,
  onClose,
  restoreFocusTo = null,
}: Props) {
  const queryClient = useQueryClient();
  const onCloseRef = useRef(onClose);
  const overlayScope = useOverlayScope();
  const backdropRef = useRef<HTMLDivElement>(null);
  const tabsId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  // A course card opens on its title rather than the close button, so touch and mouse readers
  // do not see a focus ring on the close button; keyboard and screen readers still start inside.
  const focusTitleOnOpen = Boolean(selection.lessonSource);
  const cardAudio = useExclusiveAudio();
  // Example audio fetched while the pointer rests on its button, kept as Blob
  // URLs for this card. A click then plays from memory instead of starting a
  // download. Only finished fetches are used: playback must start inside the
  // click, so it never waits on one still in flight.
  const prefetchedAudioRef = useRef(new Map<string, string>());
  const prefetchingAudioRef = useRef(new Set<string>());
  const selectedRangeRef = useRef<Range | null>(null);
  const selectedAnchorRef = useRef<CardAnnotationSelector | null>(null);
  const selectedTextRef = useRef('');
  const originalScopeAnchorRef = useRef<CardAnnotationSelector | null>(null);
  const [selectionScope, setSelectionScope] = useState('original');
  const [detailHost, setDetailHost] = useState<HTMLDivElement | null>(null);
  const [noteDraft, setNoteDraft] = useState<NoteDraft | null>(null);
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteExit, setNoteExit] = useState<'note' | 'card' | 'delete' | 'route' | null>(null);
  const [previewExpanded, setPreviewExpanded] = useState(false);
  const lookupSourceRef = useRef<Record<string, unknown>>({});
  const toolbarRef = useRef<HTMLDivElement>(null);
  const toolbarFirstActionRef = useRef<HTMLButtonElement>(null);
  const generateTriggerRef = useRef<HTMLButtonElement>(null);
  const lookupTriggerRef = useRef<HTMLButtonElement>(null);
  const focusToolbarAfterSelectionRef = useRef(false);
  const keyboardSelectionRef = useRef(false);
  // One id per modal mount. The "card was opened" fact belongs to the modal,
  // not to the sidebar that renders it: the sidebar lives inside the content
  // tab and unmounts whenever the user visits 生成信息, so a key minted there
  // is new on every return and the server can never dedupe it.
  const modalOpenIdRef = useRef('');
  if (!modalOpenIdRef.current) modalOpenIdRef.current = crypto.randomUUID();
  const routeBlocker = useBlocker(Boolean(noteBusy || (noteDraft && noteDraft.text !== noteDraft.initialText)));
  useEffect(() => {
    if (routeBlocker.state === 'blocked') setNoteExit('route');
  }, [routeBlocker.state]);
  const cancelNoteExit = () => {
    if (routeBlocker.state === 'blocked') routeBlocker.reset();
    setNoteExit(null);
    focusNote();
  };
  const [tab, setTab] = useState<'content' | 'intel'>('content');
  const [readingsPreference, setReadingsPreference] = useState<ReadingsPreference>(
    () => (typeof window === 'undefined' ? DEFAULT_READINGS : readStoredShowReadings())
  );
  const [renderedHtml, setRenderedHtml] = useState('');
  const [annotationSnapshot, setAnnotationSnapshot] = useState<CardAnnotation[]>([]);
  const [annotationMode, setAnnotationMode] = useState<'pending' | 'annotations' | 'unavailable'>('pending');
  const [isSavingAnnotation, setIsSavingAnnotation] = useState(false);
  const [hasSelection, setHasSelection] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [toolbar, setToolbar] = useState<SelectionToolbarState | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [genMenuOpen, setGenMenuOpen] = useState(false);
  const [colorMenuOpen, setColorMenuOpen] = useState(false);
  const [knowledgeDraft, setKnowledgeDraft] = useState<KnowledgeLookupDraft | null>(null);
  const [pronunciationDetailTokenKey, setPronunciationDetailTokenKey] = useState<string | null>(null);
  const overlayStateRef = useRef({ toolbar, confirmDelete, knowledgeDraft, noteDraft });
  overlayStateRef.current = { toolbar, confirmDelete, knowledgeDraft, noteDraft };
  const toastTimerRef = useRef<number | null>(null);
  const annotationStateRef = useRef<{
    target: AnnotationTarget;
    annotations: CardAnnotation[];
  } | null>(null);
  const cardQuery = useQuery({
    queryKey: selection.lessonSource ? ['handbook-modal', selection.folder, selection.baseName, selection.lessonSource.digest] : ['card', selection.folder, selection.baseName],
    queryFn: () => selection.lessonSource ? Promise.resolve({ markdown: selection.lessonSource.markdown, record: null }) : factoryApi.card(selection),
  });
  const generationId = cardQuery.data?.record?.id || selection.generationId || null;
  const legacyRubyCard = LEGACY_RUBY_PATTERN.test(cardQuery.data?.markdown || '');
  const readingsKind: keyof ReadingsPreference = selection.lessonSource ? 'lesson' : legacyRubyCard ? 'legacy' : 'current';
  const showReadings = readingsPreference[readingsKind];
  const toggleReadings = () => {
    const next = !showReadings;
    setReadingsPreference((current) => ({ ...current, [readingsKind]: next }));
    storeFlag(READINGS_KEYS[readingsKind], next);
  };
  const [hideLessonZh, setHideLessonZh] = useState(() => typeof window !== 'undefined' && readStoredFlag(LESSON_HIDE_ZH_STORAGE_KEY, false));
  const cardReaderShadowConfig = useQuery({
    queryKey: ['card-reader-shadow', 'config'],
    queryFn: factoryApi.cardReaderShadowConfig,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  useQuery({
    queryKey: ['card-reader-shadow', generationId],
    queryFn: () => factoryApi.cardReaderShadow(Number(generationId)),
    enabled: Boolean(generationId) && cardReaderShadowConfig.data?.enabled === true,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const canaryEligible = Boolean(
    generationId
    && selection.cardType === 'trilingual'
    && cardReaderShadowConfig.data?.canaryEnabled
    && cardReaderShadowConfig.data.canaryGenerationIds.includes(Number(generationId))
  );
  const cardReaderCanary = useQuery({
    queryKey: ['card-reader-canary', generationId],
    queryFn: () => factoryApi.cardReaderCanary(Number(generationId)),
    enabled: canaryEligible,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const displayTitle = extractMarkdownTitle(cardQuery.data?.markdown || '', selection.title);
  const lesson = selection.lessonSource;
  const [lessonTitleMain, lessonTitleSub] = splitLessonTitle(displayTitle);
  // Reading aids read the Markdown, never the rendered body, so nothing they
  // show enters the text that highlights are anchored to.
  const summary = useMemo(() => (
    selection.cardType === 'trilingual' ? extractTrilingualSummary(cardQuery.data?.markdown || '') : null
  ), [cardQuery.data?.markdown, selection.cardType]);
  const grammarSummary = useMemo(() => (
    selection.cardType === 'grammar_ja' ? extractGrammarSummary(cardQuery.data?.markdown || '') : null
  ), [cardQuery.data?.markdown, selection.cardType]);
  const outline = useMemo(() => (
    selection.cardType === 'scenario_phrase' ? extractScenarioOutline(cardQuery.data?.markdown || '') : []
  ), [cardQuery.data?.markdown, selection.cardType]);
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  // With translations covered, a tap on one uncovers just that line.
  useEffect(() => {
    if (!scrollRoot || !lesson || !hideLessonZh) return undefined;
    const reveal = (event: MouseEvent) => {
      const line = event.target instanceof Element ? event.target.closest('.lesson-card-zh') : null;
      if (line) line.classList.toggle('is-revealed');
    };
    scrollRoot.addEventListener('click', reveal);
    return () => scrollRoot.removeEventListener('click', reveal);
  }, [scrollRoot, lesson, hideLessonZh]);
  const toggleHideLessonZh = () => {
    const next = !hideLessonZh;
    setHideLessonZh(next);
    storeFlag(LESSON_HIDE_ZH_STORAGE_KEY, next);
    if (next) scrollRoot?.querySelectorAll('.lesson-card-zh.is-revealed').forEach((line) => line.classList.remove('is-revealed'));
  };
  const getContentRoot = useCallback(() => contentRef.current, []);

  useEffect(() => {
    if (!renderedHtml) return;
    let frame = 0;
    const ready = () => {
      if (!contentRef.current?.textContent) { frame = requestAnimationFrame(ready); return; }
      frame = requestAnimationFrame(() => markUiInteractionEnd('card-modal-open'));
    };
    frame = requestAnimationFrame(ready);
    return () => cancelAnimationFrame(frame);
  }, [renderedHtml]);

  useEffect(() => setPreviewExpanded(false), [toolbar?.phrase]);

  useEffect(() => {
    if (!noteExit) return;
    const frame = window.requestAnimationFrame(() => {
      document.querySelector<HTMLButtonElement>('.note-exit-confirm button')?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [noteExit]);

  useEffect(() => {
    onCloseRef.current = () => requestNoteExit('card');
  });

  useEffect(() => {
    if (!noteDraft || (noteDraft.text === noteDraft.initialText && !noteBusy)) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [noteDraft, noteBusy]);

  useEffect(() => {
    const markdown = cardQuery.data?.markdown;
    if (!markdown) return;
    let cancelled = false;
    const freshHtml = renderCardMarkdown(markdown, selection.cardType, selection.folder, { readingLayout: true });
    annotationStateRef.current = null;
    setAnnotationSnapshot([]);
    setAnnotationMode('pending');
    setRenderedHtml(freshHtml);

    const renderAnnotations = (annotations: CardAnnotation[]) => {
      const wrapper = document.createElement('div');
      wrapper.innerHTML = freshHtml;
      applyAnnotations(wrapper, annotations);
      return wrapper.firstElementChild?.outerHTML || freshHtml;
    };
    const generationId = cardQuery.data?.record?.id;
    if (!generationId) {
      setAnnotationMode('unavailable');
    } else {
      factoryApi.annotations('generation', generationId)
        .then((result) => {
          if (cancelled) return;
          annotationStateRef.current = {
            target: result.target,
            annotations: result.annotations,
          };
          setAnnotationSnapshot(result.annotations);
          setRenderedHtml(renderAnnotations(result.annotations));
          setAnnotationMode('annotations');
        })
        .catch(() => {
          if (!cancelled) {
            setAnnotationSnapshot([]);
            setAnnotationMode('unavailable');
          }
        });
    }
    return () => {
      cancelled = true;
    };
  }, [cardQuery.data?.markdown, cardQuery.data?.record?.id, readOnly, selection]);

  useEffect(() => {
    const previous = restoreFocusTo
      || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const previousOverflow = document.body.style.overflow;
    if (!overlayScope.native) document.body.style.overflow = 'hidden';
    (focusTitleOnOpen ? titleRef.current : closeRef.current)?.focus();
    const restoreBackground = !overlayScope.native && backdropRef.current ? isolateDialogBackground(backdropRef.current) : () => {};
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      // The nested confirmation owns both Tab and Escape, even with body portals.
      if (overlayStateRef.current.confirmDelete || target?.closest('.note-exit-confirm')) return;
      if (event.key === 'Escape') {
        // Radix menus are portaled outside the dialog. Let their own Escape and
        // focus-restoration contract run before considering the dialog close.
        if (target?.closest('.csa-gen-menu, .note-exit-confirm')) return;
        if (target?.closest('.manual-tag-dialog')) return;
        if (target?.closest('.pronunciation-popover')) return;
        if (overlayStateRef.current.knowledgeDraft) {
          event.preventDefault();
          setKnowledgeDraft(null);
          lookupTriggerRef.current?.focus({ preventScroll: true });
          return;
        }
        if (target?.closest('.csa-tts-language')) return;
        if (overlayStateRef.current.noteDraft && !target?.closest('.card-selection-toolbar')) {
          event.preventDefault();
          onCloseRef.current();
          return;
        }
        if (overlayStateRef.current.toolbar) {
          event.preventDefault();
          setToolbar(null);
          contentRef.current?.focus({ preventScroll: true });
          return;
        }
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || overlayScope.native) return;
      const dialog = closeRef.current?.closest('[role="dialog"]');
      const focusable = Array.from(dialog?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex="0"]'
      ) || []).filter((node) => node.tabIndex >= 0 && node.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || (focusTitleOnOpen && document.activeElement === titleRef.current))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (!overlayScope.native) document.body.style.overflow = previousOverflow;
      restoreBackground();
      cardAudio.stop();
      previous?.focus({ preventScroll: true });
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per open; only cardAudio.stop is stable
  }, [cardAudio.stop, restoreFocusTo, overlayScope.native, focusTitleOnOpen]);

  useEffect(() => {
    const guard = overlayScope.closeGuard;
    if (!guard) return;
    guard.current = () => onCloseRef.current();
    return () => { guard.current = null; };
  }, [overlayScope.closeGuard]);

  const dismissDelete = () => {
    setConfirmDelete(false);
    window.requestAnimationFrame(() => {
      backdropRef.current?.querySelector<HTMLButtonElement>('[data-testid="card-more-menu-trigger"]')?.focus({ preventScroll: true });
    });
  };

  const deleteMutation = useMutation({
    mutationFn: () => factoryApi.deleteRecord(cardQuery.data?.record || null, selection),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['folders'] });
      await queryClient.invalidateQueries({ queryKey: ['files'] });
      await queryClient.invalidateQueries({ queryKey: ['history'] });
      onClose();
    },
  });

  const showToast = (message: string) => {
    setToast(message);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2400);
  };
  useEffect(() => () => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
  }, []);

  const exampleAudioUrl = (source: string) => (
    selection.lessonSource ? selection.lessonSource.audio[source] :
      `/api/folders/${encodeURIComponent(selection.folder)}/files/${encodeURIComponent(source)}`
  );

  useEffect(() => {
    const prefetched = prefetchedAudioRef.current;
    const prefetching = prefetchingAudioRef.current;
    return () => {
      prefetched.forEach((blobUrl) => URL.revokeObjectURL(blobUrl));
      prefetched.clear();
      prefetching.clear();
    };
  }, [selection.folder, selection.baseName]);

  const prefetchExampleAudio = (target: EventTarget | null) => {
    const button = target instanceof Element ? target.closest<HTMLButtonElement>('.audio-btn') : null;
    const source = button?.dataset.src;
    if (!source) return;
    const url = exampleAudioUrl(source);
    if (!url) return;
    if (prefetchedAudioRef.current.has(url) || prefetchingAudioRef.current.has(url)) return;
    prefetchingAudioRef.current.add(url);
    const prefetching = prefetchingAudioRef.current;
    void fetch(url)
      .then((response) => (response.ok ? response.blob() : null))
      .then((blob) => {
        // Dropped if the card changed while the fetch ran.
        if (!blob || prefetchingAudioRef.current !== prefetching || !prefetching.has(url)) return;
        prefetchedAudioRef.current.set(url, URL.createObjectURL(blob));
      })
      .catch(() => {})
      .finally(() => prefetching.delete(url));
  };

  useLayoutEffect(() => {
    if (!toolbar) return;
    const clampToViewport = () => {
      const node = toolbarRef.current;
      if (!node) return;
      const viewportPadding = 8;
      const dimensions = node.getBoundingClientRect();
      const range = selectedRangeRef.current;
      let anchorRect = range?.commonAncestorContainer.isConnected ? range.getBoundingClientRect() : null;
      if (toolbar.annotationId && contentRef.current) {
        const fragments = Array.from(contentRef.current.querySelectorAll<HTMLElement>('[data-annotation-id]'))
          .filter((element) => element.dataset.annotationId === toolbar.annotationId)
          .map((element) => element.getBoundingClientRect()).filter((rect) => rect.width > 0);
        if (fragments.length) {
          const left = Math.min(...fragments.map((rect) => rect.left));
          const top = Math.min(...fragments.map((rect) => rect.top));
          anchorRect = new DOMRect(left, top,
            Math.max(...fragments.map((rect) => rect.right)) - left,
            Math.max(...fragments.map((rect) => rect.bottom)) - top);
        }
      }
      const halfWidth = dimensions.width / 2;
      const minimum = viewportPadding + halfWidth;
      const maximum = window.innerWidth - viewportPadding - halfWidth;
      setToolbar((current) => {
        if (!current) return current;
        const anchorLeft = anchorRect?.width ? anchorRect.left + anchorRect.width / 2 : current.anchorLeft;
        const anchorTop = anchorRect?.width ? anchorRect.top : current.anchorTop;
        const anchorBottom = anchorRect?.width ? anchorRect.bottom : current.anchorBottom;
        const left = minimum > maximum
          ? window.innerWidth / 2
          : Math.min(maximum, Math.max(minimum, anchorLeft));
        const aboveSpace = anchorTop - viewportPadding * 2;
        const belowSpace = window.innerHeight - anchorBottom - viewportPadding * 2;
        const placeBelow = aboveSpace < dimensions.height && belowSpace > aboveSpace;
        const placementTop = placeBelow ? anchorBottom : anchorTop;
        const minimumTop = placeBelow ? 0 : dimensions.height + (viewportPadding * 2);
        const maximumTop = placeBelow
          ? window.innerHeight - dimensions.height - (viewportPadding * 2)
          : window.innerHeight - viewportPadding;
        const top = minimumTop > maximumTop
          ? window.innerHeight / 2
          : Math.min(maximumTop, Math.max(minimumTop, placementTop));
        return Math.abs(current.left - left) > 0.5 || Math.abs(current.top - top) > 0.5 || current.placeBelow !== placeBelow
          || Math.abs(current.anchorLeft - anchorLeft) > 0.5 || Math.abs(current.anchorTop - anchorTop) > 0.5 || Math.abs(current.anchorBottom - anchorBottom) > 0.5
          ? { ...current, left, top, placeBelow, anchorLeft, anchorTop, anchorBottom }
          : current;
      });
    };
    clampToViewport();
    // ResizeObserver, visualViewport and window resize may fire in one frame.
    // Measure once, keeping the first placement synchronous to avoid a flash.
    let frame = 0;
    const scheduleClamp = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => { frame = 0; clampToViewport(); });
    };
    const resizeObserver = typeof ResizeObserver === 'function'
      ? new ResizeObserver(scheduleClamp)
      : null;
    if (resizeObserver && toolbarRef.current) resizeObserver.observe(toolbarRef.current);
    if (resizeObserver && contentRef.current) resizeObserver.observe(contentRef.current);
    window.addEventListener('resize', scheduleClamp);
    window.visualViewport?.addEventListener('resize', scheduleClamp);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      window.removeEventListener('resize', scheduleClamp);
      window.visualViewport?.removeEventListener('resize', scheduleClamp);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- re-measures only when the toolbar position fields change
  }, [
    toolbar?.annotationId,
    toolbar?.anchorLeft,
    toolbar?.left,
    toolbar?.phrase,
    toolbar?.placeBelow,
    toolbar?.top,
  ]);

  useEffect(() => {
    if (!toolbar || !focusToolbarAfterSelectionRef.current) return;
    window.requestAnimationFrame(() => {
      const firstAction = toolbarFirstActionRef.current
        || (readOnly ? toolbarRef.current?.querySelector<HTMLButtonElement>('button:not([disabled])') : null);
      if (firstAction) { focusToolbarAfterSelectionRef.current = false; firstAction.focus({ preventScroll: true }); }
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- moves focus only when a new selection or annotation opens the toolbar
  }, [toolbar?.annotationId, toolbar?.phrase]);

  const generateMutation = useMutation({
    mutationFn: (vars: { phrase: string; cardType: CardType }) => factoryApi.enqueue({
      phrase: vars.phrase,
      cardType: vars.cardType,
      sourceMode: 'selection',
      sourceContext: {
        surface: 'card-modal',
        generationId,
        folder: selection.folder,
        baseFilename: selection.baseName,
      },
    }),
    onSuccess: async (data, vars) => {
      rememberSubmittedJob(queryClient, data.job);
      await queryClient.invalidateQueries({ queryKey: ['queue'] });
      window.getSelection()?.removeAllRanges();
      selectedRangeRef.current = null;
      selectedAnchorRef.current = null;
      selectedTextRef.current = '';
      originalScopeAnchorRef.current = null;
      setToolbar(null);
      setGenMenuOpen(false);
      setColorMenuOpen(false);
      setKnowledgeDraft(null);
      setHasSelection(false);
      showToast(`✦ 已加入生成队列 · ${CARD_TYPE_LABEL[vars.cardType]}，完成后按生成日期归档`);
    },
    onError: (error) => {
      const duplicate = error instanceof ApiError && error.status === 409;
      showToast(duplicate ? '该短语已存在或已在生成队列中' : '生成入队失败，请重试');
    },
  });

  const knowledgeMutation = useMutation({
    mutationFn: (draft: KnowledgeLookupDraft) => knowledgeApi.lookup({
      eventKey: `card-lookup:${crypto.randomUUID()}`,
      inputText: draft.phrase,
      language: draft.language!,
      kindHint: draft.kind,
      timeZone: 'Asia/Tokyo',
      sourceContext: {
        surface: 'card-modal',
        ...lookupSourceRef.current,
      },
    }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['knowledge'] });
    },
  });

  const renderAnnotationSnapshot = (annotations: CardAnnotation[]) => {
    const markdown = cardQuery.data?.markdown || '';
    const freshHtml = renderCardMarkdown(markdown, selection.cardType, selection.folder, { readingLayout: true });
    const wrapper = document.createElement('div');
    wrapper.innerHTML = freshHtml;
    applyAnnotations(wrapper, annotations);
    return wrapper.firstElementChild?.outerHTML || freshHtml;
  };

  const replaceAnnotationSnapshot = (annotations: CardAnnotation[]) => {
    const state = annotationStateRef.current;
    if (!state) return;
    annotationStateRef.current = { ...state, annotations };
    setAnnotationSnapshot(annotations);
    setRenderedHtml(renderAnnotationSnapshot(annotations));
  };

  const clearSelectionActions = () => {
    window.getSelection()?.removeAllRanges();
    selectedRangeRef.current = null;
    selectedAnchorRef.current = null;
    selectedTextRef.current = '';
    originalScopeAnchorRef.current = null;
    setHasSelection(false);
    setToolbar(null);
    setGenMenuOpen(false);
    setColorMenuOpen(false);
    setKnowledgeDraft(null);
    setPronunciationDetailTokenKey(null);
    knowledgeMutation.reset();
  };

  const saveHighlight = async (color: AnnotationColor = 'red') => {
    if (annotationMode !== 'annotations') {
      showToast('当前卡片无法保存标记，请刷新后重试');
      return;
    }
    const state = annotationStateRef.current;
    const generationId = cardQuery.data?.record?.id;
    const selector = selectedAnchorRef.current;
    if (!state || !generationId || !selector || isSavingAnnotation) return;
    setIsSavingAnnotation(true);
    try {
      const currentId = toolbar?.annotationId;
      if (currentId) {
        const current = state.annotations.find((annotation) => annotation.id === currentId);
        if (!current) throw new Error('Selected annotation is no longer available');
        const result = await factoryApi.updateAnnotation(current.id, {
          expectedVersion: current.version,
          color,
        });
        replaceAnnotationSnapshot(state.annotations.map((annotation) => (
          annotation.id === current.id ? result.annotation : annotation
        )));
        clearSelectionActions();
        showToast(`已改为${COLOR_LABEL[color]}`);
        return;
      }

      if (!selectedRangeRef.current) return;
      const result = await factoryApi.createAnnotation({
        id: crypto.randomUUID(),
        targetKind: 'generation',
        targetId: generationId,
        expectedTargetRevision: state.target.targetRevision,
        selector,
        annotationKind: 'highlight',
        color,
      });
      replaceAnnotationSnapshot([...state.annotations, result.annotation]);
      clearSelectionActions();
      showToast(`${COLOR_LABEL[color]}已保存`);
    } catch (error) {
      console.error('Cards Factory annotation save failed', error);
      const conflict = error instanceof ApiError && error.status === 409;
      showToast(conflict ? '卡片内容或标记已变化，请重新选择' : '标记保存失败，请重试');
    } finally {
      setIsSavingAnnotation(false);
    }
  };

  const removeHighlight = async () => {
    const state = annotationStateRef.current;
    const currentId = toolbar?.annotationId;
    if (!state || !currentId || isSavingAnnotation || noteBusy) return;
    if (noteDraft?.annotationId === currentId && noteDraft.text !== noteDraft.initialText) {
      showToast('请先保存或取消此标记的笔记修改');
      focusNote();
      return;
    }
    const current = state.annotations.find((annotation) => annotation.id === currentId);
    if (!current) return;
    setIsSavingAnnotation(true);
    try {
      await factoryApi.deleteAnnotation(current.id, current.version);
      replaceAnnotationSnapshot(state.annotations.filter((annotation) => annotation.id !== current.id));
      if (noteDraft?.annotationId === currentId) setNoteDraft(null);
      clearSelectionActions();
      showToast('标记已取消');
    } catch (error) {
      console.error('Cards Factory annotation removal failed', error);
      const conflict = error instanceof ApiError && error.status === 409;
      showToast(conflict ? '标记已在其它页面变化，请重新打开卡片' : '取消标记失败，请重试');
    } finally {
      setIsSavingAnnotation(false);
    }
  };

  const focusNote = () => window.requestAnimationFrame(() => {
    document.querySelector<HTMLTextAreaElement>('.csa-note-editor textarea')?.focus({ preventScroll: true });
  });
  const finishNoteExit = (action: 'note' | 'card' | 'delete' | 'route') => {
    if (noteBusy) return;
    setNoteDraft(null);
    setNoteExit(null);
    if (action === 'route' && routeBlocker.state === 'blocked') routeBlocker.proceed();
    else if (action === 'card') onClose();
    else if (action === 'delete') setConfirmDelete(true);
    else (lookupTriggerRef.current || contentRef.current)?.focus({ preventScroll: true });
  };
  const requestNoteExit = (action: 'note' | 'card' | 'delete') => {
    if (noteBusy) { showToast('正在保存笔记，请稍候'); return; }
    if (noteDraft && noteDraft.text !== noteDraft.initialText) setNoteExit(action);
    else finishNoteExit(action);
  };
  const openNote = (annotation?: CardAnnotation) => {
    if (readOnly) return;
    if (noteDraft) { focusNote(); showToast('请先保存或取消正在编辑的笔记'); return; }
    const state = annotationStateRef.current;
    const existing = annotation || state?.annotations.find((item) => item.id === toolbar?.annotationId);
    const selector = existing?.selector || selectedAnchorRef.current;
    if (!state || !selector || !generationId) { showToast('当前卡片无法添加笔记，请刷新后重试'); return; }
    const initialText = existing?.noteText || '';
    // Freeze the source anchor and version: subsequent selections must never retarget a draft.
    setNoteDraft({ initialText, text: initialText, state, selector, generationId: Number(generationId), annotationId: existing?.id || null });
  };
  const changeSelectionScope = async (scope: 'original' | 'word' | 'phrase' | 'sentence') => {
    const container = contentRef.current;
    const original = originalScopeAnchorRef.current;
    if (!container || !original) return;
    const { resizeSelectionRange } = await import('./selection-scope.mjs');
    if (originalScopeAnchorRef.current !== original || !container.isConnected) return;
    // Re-resolve after the lazy import: a background refresh may replace text nodes.
    const restored = resolveAnchor(container, original).range;
    const range = restored && (scope === 'original' ? restored : resizeSelectionRange(container, restored, scope));
    if (!range) { showToast('无法确定此范围，请手动调整选区'); return; }
    const selection = window.getSelection();
    selection?.removeAllRanges(); selection?.addRange(range);
    captureSelection(false, true, true);
    setSelectionScope(scope);
  };

  const copySelectedText = async () => {
    const text = toolbar?.phrase || selectedTextRef.current || toolbar?.rawText || '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      showToast('选区已复制');
    } catch {
      showToast('无法访问剪贴板，请检查浏览器权限');
    }
  };

  const openKnowledgeLookup = () => {
    const phrase = toolbar?.phrase || '';
    if (!phrase) return;
    const language = toolbar?.language || inferLookupLanguage(phrase);
    const generationId = cardQuery.data?.record?.id;
    lookupSourceRef.current = {
      targetKind: 'generation',
      targetId: generationId || null,
      annotationId: toolbar?.annotationId || null,
      quoteExact: selectedAnchorRef.current?.textQuote.exact || phrase,
      positionStart: selectedAnchorRef.current?.textPosition.start ?? null,
      positionEnd: selectedAnchorRef.current?.textPosition.end ?? null,
    };
    knowledgeMutation.reset();
    setKnowledgeDraft({
      phrase,
      language,
      kind: inferLookupKind(phrase, language),
    });
  };

  const activateAnnotation = (annotationId: string, focusToolbar = false) => {
    const container = contentRef.current;
    const state = annotationStateRef.current;
    const annotation = state?.annotations.find((item) => item.id === annotationId);
    if (!container || !annotation) return;
    const fragments = Array.from(
      container.querySelectorAll<HTMLElement>('[data-annotation-id]')
    ).filter((node) => node.dataset.annotationId === annotationId);
    const rects = fragments.map((node) => node.getBoundingClientRect()).filter((rect) => rect.width > 0);
    if (!rects.length) return;
    const leftEdge = Math.min(...rects.map((rect) => rect.left));
    const rightEdge = Math.max(...rects.map((rect) => rect.right));
    const topEdge = Math.min(...rects.map((rect) => rect.top));
    const bottomEdge = Math.max(...rects.map((rect) => rect.bottom));
    const placeBelow = topEdge < 64;
    const anchorLeft = leftEdge + (rightEdge - leftEdge) / 2;

    window.getSelection()?.removeAllRanges();
    selectedRangeRef.current = null;
    selectedAnchorRef.current = annotation.selector;
    selectedTextRef.current = annotation.selector.textQuote.exact;
    setHasSelection(false);
    if (annotation.noteText) openNote(annotation);
    setKnowledgeDraft(null);
    knowledgeMutation.reset();
    focusToolbarAfterSelectionRef.current = focusToolbar;
    setToolbar({
      top: placeBelow ? bottomEdge : topEdge,
      left: anchorLeft,
      anchorLeft,
      anchorTop: topEdge,
      anchorBottom: bottomEdge,
      placeBelow,
      phrase: annotation.selector.textQuote.exact,
      rawText: annotation.selector.textQuote.exact,
      annotationId,
      language: inferLookupLanguage(annotation.selector.textQuote.exact),
      pronunciationToken: null,
      contextText: annotation.selector.textQuote.exact,
    });
    setGenMenuOpen(false);
    setColorMenuOpen(false);
  };

  const captureSelection = (focusToolbar = false, ignoreAnnotationOverlap = false, preserveScope = false) => {
    const container = contentRef.current;
    if (!container) return;
    const candidate = buildSelectionCandidate(container);
    if (!candidate) {
      window.getSelection()?.removeAllRanges();
      selectedRangeRef.current = null;
      selectedAnchorRef.current = null;
      selectedTextRef.current = '';
      originalScopeAnchorRef.current = null;
      setHasSelection(false);
      setToolbar(null);
      setGenMenuOpen(false);
      setColorMenuOpen(false);
      return;
    }
    const overlappingIds = new Set(
      Array.from(container.querySelectorAll<HTMLElement>('[data-annotation-id]'))
        .filter((node) => candidate.range.intersectsNode(node))
        .map((node) => node.dataset.annotationId)
        .filter((id): id is string => Boolean(id))
    );
    if (!ignoreAnnotationOverlap && overlappingIds.size === 1) {
      activateAnnotation([...overlappingIds][0], focusToolbar);
      return;
    }
    if (!ignoreAnnotationOverlap && overlappingIds.size > 1) {
      showToast('选区包含多个标记，请点击单个标记后操作');
      setToolbar(null);
      return;
    }
    if (!preserveScope) {
      setSelectionScope('original');
    }
    selectedRangeRef.current = candidate.range.cloneRange();
    try {
      selectedAnchorRef.current = createAnchor(container, candidate.range);
    } catch {
      selectedAnchorRef.current = null;
    }
    if (!preserveScope) originalScopeAnchorRef.current = selectedAnchorRef.current;
    // Keep highlight recovery aligned with the ruby-free phrase shown in the toolbar.
    selectedTextRef.current = candidate.rawText;
    setHasSelection(true);
    const rect = candidate.range.getBoundingClientRect();
    const placeBelow = rect.top < 64;
    const anchorLeft = rect.left + rect.width / 2;
    const pronunciationToken = pronunciationTokenForRange(container, candidate.range);
    const isJapaneseProjection = rangeIntersectsPronunciationToken(container, candidate.range);
    setKnowledgeDraft(null);
    knowledgeMutation.reset();
    focusToolbarAfterSelectionRef.current = focusToolbar;
    setToolbar({
      top: placeBelow ? rect.bottom : rect.top,
      left: anchorLeft,
      anchorLeft,
      anchorTop: rect.top,
      anchorBottom: rect.bottom,
      placeBelow,
      phrase: candidate.normalized,
      rawText: candidate.rawText,
      annotationId: null,
      language: isJapaneseProjection ? 'ja' : inferLookupLanguage(candidate.normalized),
      pronunciationToken,
      contextText: candidate.contextText,
    });
    setGenMenuOpen(false);
    setColorMenuOpen(false);
  };

  useEffect(() => {
    let frame = 0;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.shiftKey && isKeyboardSelectionKey(event.key)) {
        keyboardSelectionRef.current = true;
      }
    };
    const captureKeyboardSelection = () => {
      if (!keyboardSelectionRef.current) return;
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => captureSelection(true));
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (!isKeyboardSelectionKey(event.key)) return;
      captureKeyboardSelection();
      keyboardSelectionRef.current = false;
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('selectionchange', captureKeyboardSelection);
    document.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('selectionchange', captureKeyboardSelection);
      document.removeEventListener('keyup', onKeyUp, true);
    };
  });

  const handleContentClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('.audio-btn');
    if (button) {
      const source = button.dataset.src;
      if (!source) return;
      cardAudio.stop();
      // A course card also has the sentence's own buttons above the card text.
      (selection.lessonSource ? button.closest('.react-card-scroll') : contentRef.current)
        ?.querySelectorAll('.audio-btn.is-playing').forEach((node) => node.classList.remove('is-playing'));
      button.classList.add('is-playing');
      const url = exampleAudioUrl(source);
      if (!url) { button.classList.remove('is-playing'); return; }
      void cardAudio.playUrl(
        prefetchedAudioRef.current.get(url) || url,
        {
          onEnded: () => button.classList.remove('is-playing'),
          onError: () => button.classList.remove('is-playing'),
          onStop: () => button.classList.remove('is-playing'),
        }
      ).catch(() => button.classList.remove('is-playing'));
      return;
    }
    const marker = (event.target as HTMLElement).closest<HTMLElement>('[data-annotation-id]');
    if (marker?.dataset.annotationId) activateAnnotation(marker.dataset.annotationId);
  };

  const handlePronunciationCorrectionSaved = (result: Awaited<ReturnType<typeof factoryApi.correctPronunciation>>) => {
    if (!generationId) return;
    queryClient.setQueryData(['pronunciation', 'generation', generationId], (current: {
      document: unknown;
      tokens: unknown[];
    } | undefined) => (
      current ? { ...current, document: result.document, tokens: result.tokens } : current
    ));
  };

  const preserveSelectionOutsideActions = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!(event.target instanceof HTMLElement) || !event.target.closest('button, input, select, textarea')) event.preventDefault();
  };

  const restoreGenerateTriggerFocus = (event: Event) => {
    event.preventDefault();
    generateTriggerRef.current?.focus({ preventScroll: true });
  };

  useSelectionHighlight(selectedRangeRef, toolbar);
  useToolbarNavigation(toolbarRef, Boolean(toolbar), true);

  const handleToolbarKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || !(event.target instanceof Element)
      || !event.currentTarget.contains(event.target)
      || event.target.closest('.csa-reading-details, .csa-tts-language, [role="menu"]')) return;
    if (event.currentTarget.hasAttribute('focusgroup')) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
    if (event.target instanceof HTMLSelectElement && ['Home', 'End'].includes(event.key)) return;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), select:not([disabled])')
    ).filter((button) => button.offsetParent !== null && !button.closest('[role="menu"], [role="dialog"] .csa-tts-language, .csa-reading-details'));
    if (!buttons.length) return;
    const currentIndex = buttons.indexOf(document.activeElement as HTMLElement);
    const nextIndex = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : event.key === 'ArrowLeft'
          ? (currentIndex <= 0 ? buttons.length - 1 : currentIndex - 1)
          : (currentIndex + 1) % buttons.length;
    event.preventDefault();
    buttons[nextIndex]?.focus();
  };

  const handleContentContextMenuCapture = (event: React.MouseEvent<HTMLDivElement>) => {
    const claimContextMenu = () => { event.preventDefault(); event.stopPropagation(); };
    const marker = (event.target as HTMLElement).closest<HTMLElement>('[data-annotation-id]');
    if (marker?.dataset.annotationId) {
      claimContextMenu();
      activateAnnotation(marker.dataset.annotationId, true);
      return;
    }
    const container = contentRef.current;
    if (!container) return;

    const current = buildSelectionCandidate(container);
    if (current && ((event.clientX === 0 && event.clientY === 0) || selectionRangeContainsPoint(current.range, event.clientX, event.clientY))) {
      claimContextMenu();
      window.requestAnimationFrame(() => captureSelection(true));
      return;
    }

    const storedRange = selectedRangeRef.current;
    if (storedRange && selectionRangeContainsPoint(storedRange, event.clientX, event.clientY)) {
      claimContextMenu();
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(storedRange.cloneRange());
      window.requestAnimationFrame(() => captureSelection(true));
      return;
    }

    const token = (event.target as HTMLElement).closest<HTMLElement>('.pronunciation-token');
    if (token && selectPronunciationToken(token)) {
      claimContextMenu();
      window.requestAnimationFrame(() => captureSelection(true, true));
      return;
    }

    const range = buildWordRangeAtPoint(container, event.clientX, event.clientY);
    if (range) {
      claimContextMenu();
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      window.requestAnimationFrame(() => captureSelection(true, true));
      return;
    }

    // Keep the browser's menu and existing selection when point APIs are unavailable.
  };

  const plainCardContent = renderedHtml ? (
    <div
      ref={contentRef}
      className="react-card-markdown"
      data-testid="react-card-content"
      tabIndex={0}
      aria-label="学习卡片正文，可选择文字后操作"
      onMouseUp={(event) => { if (event.button === 0) captureSelection(false); }}
      onKeyDown={(event) => {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault(); window.requestAnimationFrame(() => captureSelection(true));
        }
      }}
      onClick={handleContentClick}
      onContextMenuCapture={handleContentContextMenuCapture}
      dangerouslySetInnerHTML={{ __html: renderedHtml }}
    />
  ) : null;

  const cardContent = renderedHtml ? (
    <Suspense fallback={plainCardContent}>
      <DeferredPronunciationCardContent
        html={renderedHtml}
        document={cardReaderCanary.data?.canary.document || null}
        annotations={annotationSnapshot}
        cardType={selection.cardType}
        generationId={generationId ? Number(generationId) : null}
        readOnly={readOnly}
        showReadings={showReadings}
        contentRef={contentRef}
        onCaptureSelection={captureSelection}
        onContentClick={handleContentClick}
        onContextMenuCapture={handleContentContextMenuCapture}
        requestedDetailTokenKey={pronunciationDetailTokenKey}
        onDetailRequestHandled={() => setPronunciationDetailTokenKey(null)}
        onCorrectionSaved={handlePronunciationCorrectionSaved}
        onToast={showToast}
      />
    </Suspense>
  ) : null;

  return (
    <div ref={backdropRef} className="card-modal-backdrop" data-testid="react-card-modal" onMouseDown={(event) => {
      if (event.target === event.currentTarget) { event.preventDefault(); requestNoteExit('card'); }
    }}>
      <section className="react-card-modal" data-lesson-card={lesson ? '' : undefined} data-hide-lesson-zh={lesson && hideLessonZh || undefined} data-hide-lesson-readings={selection.lessonSource && !showReadings || undefined} role={overlayScope.native ? undefined : 'dialog'} aria-modal={overlayScope.native ? undefined : true} aria-labelledby="react-card-title">
        <header className="react-card-head">
          <div className="card-head-title">
            <h1 id="react-card-title" ref={titleRef} tabIndex={lesson ? -1 : undefined} title={displayTitle}>{lesson && lessonTitleSub
              ? <><span className="lesson-title-main">{lessonTitleMain}</span><span className="lesson-title-sep">：</span><span className="lesson-title-sub">{lessonTitleSub}</span></>
              : displayTitle}</h1>
            {lesson
              ? <>
                <span className="card-type-chip type-lesson">{lesson.lessonLabel || '课程卡'}</span>
                {lesson.speaker && <span className="lesson-speaker" data-speaker={lesson.speaker}>{lesson.speaker === 'teacher' ? '老师说' : '你说'}</span>}
              </>
              : <>
                <span className={`card-type-chip type-${selection.cardType}`}>{CARD_TYPE_LABEL[selection.cardType] || '学习卡'}</span>
                {readOnly && <span className="card-modal-readonly">READ ONLY</span>}
              </>}
            {cardQuery.data?.record?.id && (
              <Suspense fallback={null}>
                <DeferredManualTagBar
                  targetKind="generation"
                  targetId={cardQuery.data.record.id}
                  readOnly={readOnly}
                  inline
                />
              </Suspense>
            )}
          </div>
          {!lesson && <nav className="card-modal-tabs" aria-label="学习卡片视图" role="tablist" onKeyDown={(event) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === 'Home' ? 'content' : event.key === 'End' ? 'intel' : tab === 'content' ? 'intel' : 'content';
            setTab(next);
            event.currentTarget.querySelector<HTMLButtonElement>(`[data-card-tab="${next}"]`)?.focus();
          }}>
            <button id={`${tabsId}-content`} data-card-tab="content" type="button" role="tab" aria-controls={`${tabsId}-content-panel`} tabIndex={tab === 'content' ? 0 : -1} aria-selected={tab === 'content'} className={tab === 'content' ? 'active' : ''} onClick={() => setTab('content')}>学习内容</button>
            <button id={`${tabsId}-intel`} data-card-tab="intel" type="button" role="tab" aria-controls={`${tabsId}-intel-panel`} tabIndex={tab === 'intel' ? 0 : -1} aria-selected={tab === 'intel'} className={tab === 'intel' ? 'active' : ''} onClick={() => setTab('intel')}>生成信息</button>
          </nav>}
          <div className="card-head-actions">
            {!readOnly && selection.cardType === 'trilingual' && generationId && (
              <PracticeEntry generationId={generationId} />
            )}
            {tab === 'content' && !lesson && (
              <button
                className="reading-toggle-button"
                type="button"
                aria-pressed={showReadings}
                data-testid="card-reading-toggle"
                onMouseDown={(event) => event.preventDefault()}
                onClick={toggleReadings}
              >
                <Languages aria-hidden="true" /> {showReadings ? '隐藏注音' : '显示注音'}
              </button>
            )}
            {tab === 'content' && !readOnly && (
              <button
                className="highlight-selection-button"
                type="button"
                aria-label="标记为高亮"
                disabled={!hasSelection || annotationMode !== 'annotations' || isSavingAnnotation}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void saveHighlight()}
              >
                <Highlighter aria-hidden="true" /> {isSavingAnnotation ? '保存中…' : '标记'}
              </button>
            )}
            {!readOnly && <CardMoreMenu onDelete={() => requestNoteExit('delete')} />}
            <button ref={closeRef} className="icon-button" type="button" aria-label="关闭学习卡片" data-testid="react-card-modal-close" onClick={() => requestNoteExit('card')}>
              <X aria-hidden="true" />
            </button>
          </div>
        </header>

        <Suspense fallback={null}>
          <DeferredCardOpenRecorder
            generationId={generationId}
            openEventKey={`card-open:${modalOpenIdRef.current}`}
            phrase={cardQuery.data?.record?.phrase || selection.title}
            cardType={selection.cardType}
            readOnly={readOnly}
          />
        </Suspense>

        <div ref={setScrollRoot} className="react-card-scroll" onScroll={() => {
          setToolbar(null);
        }}>
          <div
            {...(lesson
              ? { role: 'region', 'aria-label': '学习内容' }
              : { role: 'tabpanel', id: `${tabsId}-content-panel`, 'aria-labelledby': `${tabsId}-content` })}
            tabIndex={0}
            hidden={tab !== 'content'}
          >
          {cardQuery.isLoading && <div className="modal-state">正在读取 Markdown…</div>}
          {cardQuery.isError && <div className="modal-state error">无法读取卡片内容。</div>}
          {tab === 'content' && renderedHtml && (
            <div className={`card-content-layout${summary || grammarSummary ? ' has-summary' : ''}${outline.length ? ' has-outline' : ''}`}>
              {outline.length > 0 && (
                <Suspense fallback={null}>
                  <DeferredScenarioOutline items={outline} getContentRoot={getContentRoot} scrollRoot={scrollRoot} />
                </Suspense>
              )}
              <div
                className="card-reading-column"
                onPointerOver={(event) => { if (event.pointerType === 'mouse') prefetchExampleAudio(event.target); }}
                onFocusCapture={(event) => prefetchExampleAudio(event.target)}
              >
                {lesson && (
                  <div className="lesson-card-tools" role="group" aria-label="显示方式">
                    <button type="button" role="switch" aria-checked={showReadings} onClick={toggleReadings}>
                      <Languages aria-hidden="true" />显示注音<span className="lesson-tool-state" aria-hidden="true">{showReadings ? '开' : '关'}</span>
                    </button>
                    <button type="button" role="switch" aria-checked={hideLessonZh} onClick={toggleHideLessonZh}>
                      <EyeOff aria-hidden="true" />遮住中文<span className="lesson-tool-state" aria-hidden="true">{hideLessonZh ? '开' : '关'}</span>
                    </button>
                    {hideLessonZh && <span className="lesson-card-tools-hint">中文已遮住，点一下就能看。</span>}
                  </div>
                )}
                {lesson?.lead && <LessonCardLead lead={lesson.lead} onClick={handleContentClick} />}
                {summary && (
                  <Suspense fallback={null}>
                    <DeferredCardSummaryStrip summary={summary} showReadings={showReadings} generationId={generationId ? Number(generationId) : null} />
                  </Suspense>
                )}
                {grammarSummary && (
                  <Suspense fallback={null}>
                    <DeferredGrammarSummaryStrip summary={grammarSummary} segmented={Boolean(lesson)} />
                  </Suspense>
                )}
                {cardContent}
                {lesson && <p className="lesson-card-source">出自：{lesson.lessonTitle}</p>}
              </div>
            </div>
          )}
          </div>
          {!lesson && <div role="tabpanel" id={`${tabsId}-intel-panel`} aria-labelledby={`${tabsId}-intel`} tabIndex={0} hidden={tab !== 'intel'}>
          {tab === 'intel' && (
            <Suspense fallback={<div className="modal-panel-loading" role="status">正在载入生成信息…</div>}>
              <DeferredCardEngagementSummary generationId={generationId ? Number(generationId) : null} />
              <DeferredIntelPanel record={cardQuery.data?.record || null} />
            </Suspense>
          )}
          </div>}
        </div>
        {lesson && <LessonCardPager lesson={lesson} />}

        {tab === 'content' && toolbar && (
          <div
            ref={toolbarRef}
            className="card-selection-toolbar"
            data-testid="card-selection-toolbar"
            data-placement={toolbar.placeBelow ? 'below' : 'above'}
            style={{ top: toolbar.top, left: toolbar.left }}
            role="toolbar"
            aria-label="选区操作"
            onMouseDown={preserveSelectionOutsideActions}
            onKeyDown={handleToolbarKeyDown}
          >
            <div className="csa-context-row" data-testid="card-selection-context-row">
              <output
                className={`csa-selection-preview${previewExpanded ? ' is-expanded' : ''}`}
                data-testid="card-selection-preview"
                title={toolbar.phrase}
              >
                <span>已选</span>
                <strong tabIndex={previewExpanded ? 0 : undefined}>{toolbar.phrase}</strong>
                {toolbar.phrase.length > 16 && <button type="button" aria-expanded={previewExpanded}
                  onClick={() => setPreviewExpanded((value) => !value)}>{previewExpanded ? '收起全文' : '展开选区全文'}</button>}
              </output>
              <div className="csa-gloss-slot">
                <Suspense fallback={<span className="csa-gloss is-muted" role="status">正在载入本地释义…</span>}>
                  <DeferredSelectionGlossaryInline
                    key={[toolbar.phrase, toolbar.contextText, toolbar.language, toolbar.pronunciationToken?.readingHiragana].join('|')}
                    detailHost={detailHost}
                    readOnly={readOnly}
                    onNote={() => openNote()}
                    onKnowledge={openKnowledgeLookup}
                    phrase={toolbar.phrase}
                    language={toolbar.language}
                    generationId={generationId ? Number(generationId) : null}
                    contextLabel={displayTitle}
                    contextText={toolbar.contextText}
                    readingHint={toolbar.pronunciationToken?.readingHiragana || null}
                    onToast={showToast}
                  />
                </Suspense>
              </div>
            </div>
            <Suspense fallback={<span role="status">正在载入选区操作…</span>}><div className="csa-action-row" data-testid="card-selection-action-row">
              <div className="csa-action-tabs">
                {!readOnly && <DeferredSelectionHighlightAction colorMenuOpen={colorMenuOpen} setColorMenuOpen={setColorMenuOpen}
                  toolbarFirstActionRef={(node) => {
                    toolbarFirstActionRef.current = node;
                    if (node && focusToolbarAfterSelectionRef.current) {
                      focusToolbarAfterSelectionRef.current = false;
                      node.focus({ preventScroll: true });
                    }
                  }} annotationMode={annotationMode} isSavingAnnotation={isSavingAnnotation}
                  annotationId={toolbar.annotationId} colors={HIGHLIGHT_COLORS} saveHighlight={saveHighlight} />}
                {!readOnly && toolbar.annotationId && (
                  <button
                    type="button"
                    className="csa-icon-action csa-remove-highlight"
                    aria-label="取消标记"
                    title="取消标记"
                    disabled={isSavingAnnotation}
                    onClick={() => void removeHighlight()}
                  >
                    <Eraser aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  className="csa-icon-action"
                  aria-label="复制选区"
                  title="复制选区"
                  onClick={() => void copySelectedText()}
                >
                  <Copy aria-hidden="true" />复制
                </button>
                <Suspense fallback={<span className="csa-tool-loading" aria-label="正在载入朗读工具" />}>
                  <DeferredSelectionTtsControls phrase={toolbar.phrase} languageHint={toolbar.language} feedbackHost={detailHost} />
                </Suspense>
                <Suspense fallback={null}><DeferredSelectionMoreActions hasPronunciation={Boolean(toolbar.pronunciationToken)} readOnly={readOnly}
                  triggerRef={lookupTriggerRef} onKnowledge={openKnowledgeLookup} onNote={() => openNote()}
                  onPronunciation={() => setPronunciationDetailTokenKey(toolbar.pronunciationToken?.tokenKey || null)} /></Suspense>
              </div>
              {!selection.lessonSource && <div className="csa-primary-actions">
                <DeferredSelectionGenerateAction genMenuOpen={genMenuOpen} setGenMenuOpen={setGenMenuOpen}
                  generateTriggerRef={generateTriggerRef} pending={generateMutation.isPending} restoreGenerateTriggerFocus={restoreGenerateTriggerFocus}
                  types={SELECTION_CARD_TYPES} labels={CARD_TYPE_LABEL} onGenerate={(type) => generateMutation.mutate({ phrase: toolbar.phrase, cardType: type })} />
              </div>}
            </div>
            </Suspense>
            {!toolbar.annotationId && <Suspense fallback={null}><DeferredSelectionScopeControls value={selectionScope} onChange={(scope) => void changeSelectionScope(scope)} /></Suspense>}
            <div ref={setDetailHost} />

          </div>
        )}

        {noteDraft && !readOnly && (
          <Suspense fallback={<div className="card-note-panel" role="status">正在载入笔记…</div>}>
            <div className="card-note-panel">
              <DeferredSelectionNoteEditor draft={noteDraft}
                onChange={(text) => setNoteDraft((current) => current ? { ...current, text } : null)}
                onBusyChange={setNoteBusy} onClose={() => requestNoteExit('note')} onToast={showToast}
                onSaved={(annotation) => {
                  const latest = annotationStateRef.current?.annotations || [];
                  replaceAnnotationSnapshot([...latest.filter((item) => item.id !== annotation.id), annotation]);
                  setNoteDraft(null); clearSelectionActions(); contentRef.current?.focus({ preventScroll: true });
                }} />
            </div>
          </Suspense>
        )}
        {noteExit && (
          <div className="note-exit-backdrop" onKeyDown={(event) => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelNoteExit(); }
            if (event.key === 'Tab') {
              event.preventDefault();
              const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button');
              (document.activeElement === buttons[0] ? buttons[1] : buttons[0])?.focus();
            }
          }}>
            <div className="note-exit-confirm" role="alertdialog" aria-modal="true" aria-labelledby="note-exit-title" aria-describedby="note-exit-description">
              <strong id="note-exit-title">笔记尚未保存</strong>
              <p id="note-exit-description">离开会丢弃这次修改。可以继续编辑并保存。</p>
              <button type="button" autoFocus onClick={() => { cancelNoteExit(); }}>继续编辑</button>
              <button type="button" className="danger-button" disabled={noteBusy} onClick={() => finishNoteExit(noteExit)}>放弃修改{noteExit === 'card' ? '并关闭' : ''}</button>
            </div>
          </div>
        )}

        {knowledgeDraft && (
          <Suspense fallback={<div className="card-knowledge-loading" role="status">正在载入知识查询…</div>}>
            <DeferredSelectionKnowledgePanel
              draft={knowledgeDraft}
              result={knowledgeMutation.data?.lookup || null}
              error={knowledgeMutation.isError ? lookupErrorMessage(knowledgeMutation.error) : ''}
              pending={knowledgeMutation.isPending}
              onChange={(next) => {
                knowledgeMutation.reset();
                setKnowledgeDraft(next);
              }}
              onSubmit={() => {
                if (knowledgeDraft.language && !knowledgeMutation.isPending) {
                  knowledgeMutation.mutate(knowledgeDraft);
                }
              }}
              onClose={() => {
                setKnowledgeDraft(null);
                knowledgeMutation.reset();
                (lookupTriggerRef.current || contentRef.current)?.focus({ preventScroll: true });
              }}
            />
          </Suspense>
        )}

        {toast && <div className="card-selection-toast" role="status">{toast}</div>}

        {confirmDelete && !readOnly && (
          <DialogSurface role="alertdialog" ariaLabel="确认删除卡片" size="small" className="card-delete-confirm"
            busy={deleteMutation.isPending} onClose={dismissDelete} restoreFocus={false} lockBodyScroll={false}>
            <strong>删除此学习卡片？</strong>
            <p>卡片、音频和关联记录都会被删除。</p>
            {deleteMutation.isError && <p className="form-error">删除失败，请重试。</p>}
            <div>
              <button type="button" data-dialog-initial-focus disabled={deleteMutation.isPending} onClick={dismissDelete}>取消</button>
              <button className="danger-button" type="button" disabled={deleteMutation.isPending} onClick={() => deleteMutation.mutate()}>
                {deleteMutation.isPending ? '删除中…' : '确认删除'}
              </button>
            </div>
          </DialogSurface>
        )}
      </section>
    </div>
  );
}
