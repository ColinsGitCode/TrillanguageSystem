import { useOverlayScope } from '../../components/overlays/OverlayScope';
import { useSelectionHighlight } from './useSelectionHighlight';
import { useToolbarNavigation } from './useToolbarNavigation';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import {
  Copy,
  Eraser,
  Highlighter,
  EyeOff,
  Languages,
  X,
} from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { knowledgeApi } from '../knowledge/knowledge-api';
import { cardsApi } from '../../lib/cards/cards-api';
import { PracticeEntry } from '../practice/PracticeEntry';
import { rememberSubmittedJob } from '../../lib/cards/queue-cache';
import type { AnnotationColor, CardAnnotation } from '../../lib/cards/cards-api';
import type { CardModalNavigation, ReaderSelection, CardType } from '../../lib/cards/types';
import { ApiError } from '../../lib/api/client';
import { DialogSurface } from '../../components/overlays';
import { markUiInteractionEnd } from '../../lib/performance';
import { createAnchor, resolveAnchor } from '../../lib/annotations/annotation-anchor.mjs';
import type { CardAnnotationSelector } from '../../lib/annotations/annotation-render.mjs';
import {
  buildSelectionCandidate,
  buildWordRangeAtPoint,
  selectionRangeContainsPoint,
} from './selection';
import { useCardSource } from './useCardSource';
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
} from '../../lib/pronunciation/pronunciation-overlay';
import {
  CARD_TYPE_LABEL,
  HIGHLIGHT_COLORS,
  SELECTION_CARD_TYPES,
  lookupErrorMessage,
} from './card-modal-model';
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
const DeferredLessonCardLead = lazy(() => import('./LessonCardNav').then((m) => ({ default: m.LessonCardLead })));
const DeferredLessonCardPager = lazy(() => import('./LessonCardNav').then((m) => ({ default: m.LessonCardPager })));
const DeferredLessonMarkButton = lazy(() => import('./LessonCardNav').then((m) => ({ default: m.LessonMarkButton })));
import {
  handleToolbarKeyDown,
  preserveSelectionOutsideActions,
  useToolbarViewportClamp,
  type SelectionToolbarState,
} from './selection-toolbar';
import { useCardDialogKeyboard } from './useCardDialogKeyboard';
import { useCardReaderCanary } from './useCardReaderCanary';
import { useCardControls } from './useCardControls';
import { useCardAnnotations } from './useCardAnnotations';
import { useCardNotes } from './useCardNotes';
import { useCardAudio } from './useCardAudio';
import '../../styles/card-modal.css';

const DeferredSelectionMoreActions = lazy(() => import('./SelectionExtraControls').then((m) => ({ default: m.SelectionMoreActions })));
const DeferredSelectionScopeControls = lazy(() => import('./SelectionExtraControls').then((m) => ({ default: m.SelectionScopeControls })));
const DeferredSelectionHighlightAction = lazy(() => import('./SelectionMenuActions').then((m) => ({ default: m.SelectionHighlightAction })));
const DeferredSelectionGenerateAction = lazy(() => import('./SelectionMenuActions').then((m) => ({ default: m.SelectionGenerateAction })));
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
const DeferredCardModalPager = lazy(() => import('./CardModalPager').then((m) => ({ default: m.CardModalPager })));

type Props = {
  selection: ReaderSelection;
  readOnly?: boolean;
  navigation?: CardModalNavigation;
  onClose: () => void;
  restoreFocusTo?: HTMLElement | null;
};

export function CardModal({
  selection,
  readOnly: requestedReadOnly = false,
  navigation,
  onClose,
  restoreFocusTo = null,
}: Props) {
  const queryClient = useQueryClient();
  const {
    lesson, libraryCard, markdown, record, generationId, readOnly, readingsKind, displayTitle,
    lessonTitleMain, lessonTitleSub, summary, grammarSummary, outline, identity, audioUrl, loading, failed,
  } = useCardSource(selection, requestedReadOnly);
  const onCloseRef = useRef(onClose);
  const overlayScope = useOverlayScope();
  const backdropRef = useRef<HTMLDivElement>(null);
  const tabsId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  // A course card opens on its title rather than the close button, so touch and mouse readers
  // do not see a focus ring on the close button; keyboard and screen readers still start inside.
  const focusTitleOnOpen = Boolean(lesson);
  const selectedRangeRef = useRef<Range | null>(null);
  const selectedAnchorRef = useRef<CardAnnotationSelector | null>(null);
  const selectedTextRef = useRef('');
  const originalScopeAnchorRef = useRef<CardAnnotationSelector | null>(null);
  const [selectionScope, setSelectionScope] = useState('original');
  const [detailHost, setDetailHost] = useState<HTMLDivElement | null>(null);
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
  const [tab, setTab] = useState<'content' | 'intel'>('content');
  const [readingsPreference, setReadingsPreference] = useState<ReadingsPreference>(
    () => (typeof window === 'undefined' ? DEFAULT_READINGS : readStoredShowReadings())
  );
  const [hasSelection, setHasSelection] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [toolbar, setToolbar] = useState<SelectionToolbarState | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [genMenuOpen, setGenMenuOpen] = useState(false);
  const [colorMenuOpen, setColorMenuOpen] = useState(false);
  const [knowledgeDraft, setKnowledgeDraft] = useState<KnowledgeLookupDraft | null>(null);
  const [pronunciationDetailTokenKey, setPronunciationDetailTokenKey] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const showToast = (message: string) => {
    setToast(message);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2400);
  };
  useEffect(() => () => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
  }, []);
  const annotation = useCardAnnotations({
    selection, identity, markdown, targetId: record?.id, readOnly, showToast,
  });
  const { renderedHtml, annotations: annotationSnapshot, annotationMode, isSavingAnnotation } = annotation;
  const notes = useCardNotes({
    onClose, onDelete: () => setConfirmDelete(true), showToast,
    restoreFocus: () => (lookupTriggerRef.current || contentRef.current)?.focus({ preventScroll: true }),
    onSaved: saved => {
      annotation.mergeAnnotation(saved);
      clearSelectionActions();
      contentRef.current?.focus({ preventScroll: true });
    },
  });
  const { requestNoteExit } = notes;
  const overlayStateRef = useRef({ toolbar, confirmDelete, knowledgeDraft, hasNote: notes.hasDraft });
  overlayStateRef.current = { toolbar, confirmDelete, knowledgeDraft, hasNote: notes.hasDraft };
  const showReadings = readingsPreference[readingsKind];
  const toggleReadings = () => {
    const next = !showReadings;
    setReadingsPreference((current) => ({ ...current, [readingsKind]: next }));
    storeFlag(READINGS_KEYS[readingsKind], next);
  };
  const [lessonMaskMode, setLessonMaskMode] = useState<LessonMaskMode>(() => (
    typeof window !== 'undefined' ? readStoredLessonMaskMode() : 'off'
  ));
  const [cardMaskMode, setCardMaskMode] = useState<LessonMaskMode>('off');
  const cardReaderCanary = useCardReaderCanary(generationId, libraryCard?.cardType);
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const audio = useCardAudio({ identity, audioUrl, scrollRoot, lesson, showToast });
  // With translations or Japanese covered, a tap on one uncovers just that line.
  const activeMaskMode = lesson ? lessonMaskMode : cardMaskMode;
  useEffect(() => {
    if (!scrollRoot || activeMaskMode === 'off') return undefined;
    const selector = lesson
      ? (activeMaskMode === 'zh' ? '.lesson-card-zh' : '.lesson-card-ja')
      : (activeMaskMode === 'zh'
        ? '.card-summary-cell.lang-zh > p, li[data-card-field="zh"] > .card-field-body, h2[data-section-lang="zh"] + ul > li > .card-field-body'
        : '.card-summary-cell.lang-ja > p, li[data-card-field="ja"] > .card-field-body, h2[data-section-lang="ja"] + ul > li[data-card-field="translation"] > .card-field-body, h2[data-section-lang="ja"] + ul > li[data-card-field="example"] > .card-field-body');
    const reveal = (event: MouseEvent) => {
      if (window.getSelection()?.isCollapsed === false) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('button, a')) return;
      const line = target?.closest(selector) || null;
      if (line) line.classList.toggle('is-revealed');
    };
    scrollRoot.addEventListener('click', reveal);
    return () => scrollRoot.removeEventListener('click', reveal);
  }, [scrollRoot, lesson, activeMaskMode]);
  const cycleLessonMaskMode = () => {
    const next: LessonMaskMode = lessonMaskMode === 'off' ? 'zh' : lessonMaskMode === 'zh' ? 'ja' : 'off';
    setLessonMaskMode(next);
    storeLessonMaskMode(next);
    scrollRoot?.querySelectorAll('.lesson-card-zh.is-revealed, .lesson-card-ja.is-revealed').forEach((line) => line.classList.remove('is-revealed'));
    titleRef.current?.querySelectorAll('.is-revealed').forEach((line) => line.classList.remove('is-revealed'));
  };
  const cycleCardMaskMode = () => {
    const next: LessonMaskMode = cardMaskMode === 'off' ? 'zh' : cardMaskMode === 'zh' ? 'ja' : 'off';
    setCardMaskMode(next);
    scrollRoot?.querySelectorAll('.is-revealed').forEach((line) => line.classList.remove('is-revealed'));
  };
  const navigateLibraryCard = (go: () => void) => {
    if (!notes.prepareNavigation()) return;
    audio.stopPlayback();
    clearSelectionActions();
    setCardMaskMode('off');
    if (scrollRoot) scrollRoot.scrollTop = 0;
    go();
  };

  const cardPagerBlocked = Boolean(confirmDelete || knowledgeDraft || notes.hasDraft || toolbar);
  const { onPrev, onNext } = navigation ?? {};
  useCardControls(scrollRoot, {
    previous: onPrev ? () => navigateLibraryCard(onPrev) : undefined,
    next: onNext ? () => navigateLibraryCard(onNext) : undefined,
    cycleMask: cycleCardMaskMode,
    toggleReadings,
    ...audio.shortcuts,
  }, Boolean(lesson) || tab !== 'content' || cardPagerBlocked, identity);
  const getContentRoot = useCallback(() => contentRef.current, []);
  // Structured examples sit beside the Markdown. Read-only course selections can span both.
  const selectionRoot = () => lesson?.lead?.ruby
    ? contentRef.current?.closest<HTMLDivElement>('.card-reading-column') : contentRef.current;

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
    onCloseRef.current = () => requestNoteExit('card');
  });

  useCardDialogKeyboard({
    restoreFocusTo, overlayScope, focusTitleOnOpen, titleRef, closeRef, backdropRef, contentRef,
    lookupTriggerRef, overlayStateRef, onCloseRef, setKnowledgeDraft, setToolbar,
  });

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
    mutationFn: () => {
      if (!libraryCard || readOnly) throw new Error('Read-only card');
      return cardsApi.deleteRecord(record, libraryCard);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['folders'] });
      await queryClient.invalidateQueries({ queryKey: ['files'] });
      await queryClient.invalidateQueries({ queryKey: ['history'] });
      onClose();
    },
  });

  useToolbarViewportClamp(toolbar, setToolbar, { toolbarRef, contentRef, selectedRangeRef });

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
    mutationFn: (vars: { phrase: string; cardType: CardType }) => cardsApi.enqueue({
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
      clearSelectionActions();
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
    const id = toolbar?.annotationId ?? null;
    const anchor = selectedAnchorRef.current;
    if (!id && !selectedRangeRef.current) return;
    if (await annotation.saveHighlight(id, anchor, color) && anchor === selectedAnchorRef.current) {
      clearSelectionActions();
    }
  };

  const removeHighlight = async () => {
    const id = toolbar?.annotationId;
    const anchor = selectedAnchorRef.current;
    if (!id || !notes.canRemove(id)) return;
    if (await annotation.removeHighlight(id)) {
      notes.onRemoved(id);
      if (anchor === selectedAnchorRef.current) clearSelectionActions();
    }
  };

  const openNote = (existing?: CardAnnotation) => {
    if (readOnly) return;
    const item = existing ?? annotationSnapshot.find(entry => entry.id === toolbar?.annotationId);
    notes.openNote(annotation.target, selectedAnchorRef.current, item);
  };

  const changeSelectionScope = async (scope: 'original' | 'word' | 'phrase' | 'sentence') => {
    const container = selectionRoot();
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
    const generationId = record?.id;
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
    const annotation = annotationSnapshot.find((item) => item.id === annotationId);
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
    const container = selectionRoot();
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
      audio.playAudioButton(button);
      return;
    }
    const marker = (event.target as HTMLElement).closest<HTMLElement>('[data-annotation-id]');
    if (marker?.dataset.annotationId) activateAnnotation(marker.dataset.annotationId);
  };

  const handlePronunciationCorrectionSaved = (result: Awaited<ReturnType<typeof cardsApi.correctPronunciation>>) => {
    if (!generationId) return;
    queryClient.setQueryData(['pronunciation', 'generation', generationId], (current: {
      document: unknown;
      tokens: unknown[];
    } | undefined) => (
      current ? { ...current, document: result.document, tokens: result.tokens } : current
    ));
  };

  const restoreGenerateTriggerFocus = (event: Event) => {
    event.preventDefault();
    generateTriggerRef.current?.focus({ preventScroll: true });
  };

  useSelectionHighlight(selectedRangeRef, toolbar);
  useToolbarNavigation(toolbarRef, Boolean(toolbar), true);

  const handleContentContextMenuCapture = (event: React.MouseEvent<HTMLDivElement>) => {
    const claimContextMenu = () => { event.preventDefault(); event.stopPropagation(); };
    const marker = (event.target as HTMLElement).closest<HTMLElement>('[data-annotation-id]');
    if (marker?.dataset.annotationId) {
      claimContextMenu();
      activateAnnotation(marker.dataset.annotationId, true);
      return;
    }
    const container = selectionRoot();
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

  const cardContent = lesson ? plainCardContent : renderedHtml ? (
    <Suspense fallback={plainCardContent}>
      <DeferredPronunciationCardContent
        html={renderedHtml}
        document={cardReaderCanary.data?.canary.document || null}
        annotations={annotationSnapshot}
        cardType={libraryCard?.cardType}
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
      <section className="react-card-modal" data-lesson-card={lesson ? '' : undefined} data-has-pager={!lesson && navigation && tab === 'content' ? '' : undefined} data-hide-lesson-zh={lesson && lessonMaskMode === 'zh' || undefined} data-hide-lesson-ja={lesson && lessonMaskMode === 'ja' || undefined} data-hide-card-zh={!lesson && cardMaskMode === 'zh' || undefined} data-hide-card-ja={!lesson && cardMaskMode === 'ja' || undefined} data-hide-lesson-readings={lesson && !showReadings || undefined} role={overlayScope.native ? undefined : 'dialog'} aria-modal={overlayScope.native ? undefined : true} aria-labelledby="react-card-title">
        <header className="react-card-head">
          <div className="card-head-title">
            <h1 id="react-card-title" ref={titleRef} tabIndex={lesson ? -1 : undefined} title={lesson && lessonMaskMode !== 'off' ? undefined : displayTitle}>{lesson && lessonTitleSub
              ? <><span key={lessonTitleMain} className="lesson-title-main lesson-card-ja" onClick={(event) => { if (lessonMaskMode === 'ja') event.currentTarget.classList.toggle('is-revealed'); }}>{lessonTitleMain}</span><span className="lesson-title-sep">：</span><span key={lessonTitleSub} className="lesson-title-sub lesson-card-zh" onClick={(event) => { if (lessonMaskMode === 'zh') event.currentTarget.classList.toggle('is-revealed'); }}>{lessonTitleSub}</span></>
              : displayTitle}</h1>
            {lesson
              ? <>
                <span className="card-type-chip type-lesson">{lesson.lessonLabel || '课程卡'}</span>
                {lesson.speaker && <span className="lesson-speaker" data-speaker={lesson.speaker}>{lesson.speaker === 'teacher' ? '老师说' : '你说'}</span>}
              </>
              : <>
                <span className={`card-type-chip type-${selection.cardType}`}>{libraryCard ? CARD_TYPE_LABEL[libraryCard.cardType] : '学习卡'}</span>
                {readOnly && <span className="card-modal-readonly">READ ONLY</span>}
              </>}
            {record?.id && (
              <Suspense fallback={null}>
                <DeferredManualTagBar
                  targetKind="generation"
                  targetId={record.id}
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
          {lesson && (
            <div className="lesson-card-tools" role="group" aria-label="学习卡操作">
              {lesson.mark && lesson.slug && (
                <Suspense fallback={null}>
                  <DeferredLessonMarkButton slug={lesson.slug} id={selection.baseName} mark={lesson.mark} onToast={showToast} />
                </Suspense>
              )}
              <button type="button" role="switch" aria-checked={showReadings} onClick={toggleReadings}>
                <Languages aria-hidden="true" />显示注音<span className="lesson-tool-state" aria-hidden="true">{showReadings ? '开' : '关'}</span>
              </button>
              <button
                type="button"
                aria-pressed={lessonMaskMode !== 'off'}
                aria-label={lessonMaskMode === 'off' ? '自测遮罩：关闭，点击切换为遮住中文' : lessonMaskMode === 'zh' ? '自测遮罩：遮住中文，点击切换为遮住日语' : '自测遮罩：遮住日语，点击恢复全部显示'}
                title="自测模式：全显 → 遮中文 → 遮日语 (快捷键 H)"
                onClick={cycleLessonMaskMode}
              >
                <EyeOff aria-hidden="true" />自测<span className="lesson-tool-state" aria-hidden="true">{lessonMaskMode === 'off' ? '关' : lessonMaskMode === 'zh' ? '遮中' : '遮日'}</span>
              </button>
            </div>
          )}
          <div className="card-head-actions">
            {!readOnly && selection.cardType === 'trilingual' && generationId && (
              <PracticeEntry generationId={generationId} />
            )}
            {tab === 'content' && !lesson && (
              <>
                <button
                  className="reading-toggle-button"
                  type="button"
                  aria-label={showReadings ? '隐藏注音' : '显示注音'}
                  title={showReadings ? '隐藏注音 (快捷键 R)' : '显示注音 (快捷键 R)'}
                  aria-pressed={showReadings}
                  data-testid="card-reading-toggle"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={toggleReadings}
                >
                  <Languages aria-hidden="true" /> {showReadings ? '隐藏注音' : '显示注音'}
                </button>
                <button
                  className="reading-toggle-button card-recall-toggle"
                  type="button"
                  aria-pressed={cardMaskMode !== 'off'}
                  aria-label={cardMaskMode === 'off' ? '自测遮罩：关闭，点击切换为遮住中文' : cardMaskMode === 'zh' ? '自测遮罩：遮住中文，点击切换为遮住日语' : '自测遮罩：遮住日语，点击恢复全部显示'}
                  title="自测模式：全显 → 遮中文 → 遮日语 (快捷键 H)"
                  data-testid="card-recall-toggle"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={cycleCardMaskMode}
                >
                  <EyeOff aria-hidden="true" /> {cardMaskMode === 'off' ? '自测' : cardMaskMode === 'zh' ? '遮中' : '遮日'}
                </button>
              </>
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

        {libraryCard && <Suspense fallback={null}>
          <DeferredCardOpenRecorder
            generationId={generationId}
            openEventKey={`card-open:${modalOpenIdRef.current}`}
            phrase={record?.phrase || selection.title}
            cardType={libraryCard.cardType}
            readOnly={readOnly}
          />
        </Suspense>}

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
          {loading && <div className="modal-state">正在读取 Markdown…</div>}
          {failed && <div className="modal-state error">无法读取卡片内容。</div>}
          {tab === 'content' && renderedHtml && (
            <div className={`card-content-layout${summary || grammarSummary ? ' has-summary' : ''}${outline.length ? ' has-outline' : ''}`}>
              {outline.length > 0 && (
                <Suspense fallback={null}>
                  <DeferredScenarioOutline items={outline} getContentRoot={getContentRoot} scrollRoot={scrollRoot} />
                </Suspense>
              )}
              <div
                className="card-reading-column"
                onMouseUp={(event) => {
                  if (lesson?.lead?.ruby && event.button === 0 && (event.target as Element).closest('.lesson-card-lead')) captureSelection(false);
                }}
                onContextMenuCapture={(event) => {
                  if (lesson?.lead?.ruby && (event.target as Element).closest('.lesson-card-lead')) handleContentContextMenuCapture(event);
                }}
                onPointerOver={(event) => { if (event.pointerType === 'mouse') audio.prefetchExampleAudio(event.target); }}
                onFocusCapture={(event) => audio.prefetchExampleAudio(event.target)}
              >
                {activeMaskMode !== 'off' && (
                  <p className="lesson-card-tools-hint">
                    {activeMaskMode === 'zh' ? '中文已遮住，点一下灰条就能看（快捷键 H 切换）。' : '日语已遮住，看提示开口说或点朗读盲听，点灰条核对（快捷键 H 切换）。'}
                  </p>
                )}
                {lesson?.lead && (
                  <Suspense fallback={null}>
                    <DeferredLessonCardLead
                      lead={lesson.lead}
                      onClick={handleContentClick}
                      shadowLoop={audio.shadowLoop}
                      onToggleShadowLoop={audio.toggleShadowLoop}
                    />
                  </Suspense>
                )}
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
                {Boolean(lesson?.related?.length) && <section className="lesson-related" aria-label="更多例句">
                  <h2><span>更多例句</span></h2>
                  <Suspense fallback={null}>
                    {lesson?.related?.map((sentence, index) => <DeferredLessonCardLead key={sentence.normal} lead={sentence}
                      label={'例句' + (index + 1)} variant="related" onClick={handleContentClick} />)}
                  </Suspense>
                </section>}
                {lesson && <p className="lesson-card-source">出自：{lesson.lessonTitle}</p>}
              </div>
            </div>
          )}
          </div>
          {!lesson && <div role="tabpanel" id={`${tabsId}-intel-panel`} aria-labelledby={`${tabsId}-intel`} tabIndex={0} hidden={tab !== 'intel'}>
          {tab === 'intel' && (
            <Suspense fallback={<div className="modal-panel-loading" role="status">正在载入生成信息…</div>}>
              <DeferredCardEngagementSummary generationId={generationId ? Number(generationId) : null} />
              <DeferredIntelPanel record={record} />
            </Suspense>
          )}
          </div>}
        </div>
        {lesson && (
          <Suspense fallback={null}>
            <DeferredLessonCardPager
              lesson={lesson}
              scrollRoot={scrollRoot}
              disabled={cardPagerBlocked}
              shortcuts={{
                ...audio.shortcuts,
                toggleReadings,
                cycleMask: cycleLessonMaskMode,
                ...(lesson.mark ? {
                  toggleMark: () => {
                    titleRef.current?.closest('.react-card-head')?.querySelector<HTMLButtonElement>('.lesson-mark-btn')?.click();
                  },
                } : {}),
              }}
            />
          </Suspense>
        )}

        {!lesson && navigation && tab === 'content' && (
          <Suspense fallback={null}>
            <DeferredCardModalPager
              navigation={navigation}
              onNavigate={navigateLibraryCard}
            />
          </Suspense>
        )}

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
              {!lesson && <div className="csa-primary-actions">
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

        {notes.panel}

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
