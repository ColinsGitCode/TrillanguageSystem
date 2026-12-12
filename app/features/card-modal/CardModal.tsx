import { useOverlayScope } from '../../components/overlays/OverlayScope';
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
  Highlighter,
  EyeOff,
  Languages,
  X,
} from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { cardsApi, type AnnotationColor } from '../../lib/cards/cards-api';
import { PracticeEntry } from '../practice/PracticeEntry';
import type { CardModalNavigation, ReaderSelection } from '../../lib/cards/types';
import { DialogSurface } from '../../components/overlays';
import { markUiInteractionEnd } from '../../lib/performance';
import { useCardSource } from './useCardSource';
import { CardMoreMenu } from './CardMoreMenu';
import { CARD_TYPE_LABEL } from './card-modal-model';
import { CardSelectionToolbar } from './CardSelectionToolbar';
import { useCardSelection } from './useCardSelection';
import { useSelectionCommands } from './useSelectionCommands';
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
import { useCardDialogKeyboard } from './useCardDialogKeyboard';
import { useCardReaderCanary } from './useCardReaderCanary';
import { useCardControls } from './useCardControls';
import { useCardAnnotations } from './useCardAnnotations';
import { useCardNotes } from './useCardNotes';
import { useCardAudio } from './useCardAudio';
import '../../styles/card-modal.css';

const DeferredLessonCardLead = lazy(() => import('./LessonCardNav').then((m) => ({ default: m.LessonCardLead })));
const DeferredLessonCardPager = lazy(() => import('./LessonCardNav').then((m) => ({ default: m.LessonCardPager })));
const DeferredLessonMarkButton = lazy(() => import('./LessonCardNav').then((m) => ({ default: m.LessonMarkButton })));
const DeferredIntelPanel = lazy(async () => {
  const module = await import('./IntelPanel');
  return { default: module.IntelPanel };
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
  const lookupTriggerRef = useRef<HTMLButtonElement>(null);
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
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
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
  const restoreSelectionFocus = () => (lookupTriggerRef.current || contentRef.current)?.focus({ preventScroll: true });
  const commands = useSelectionCommands({
    libraryCard, generationId, targetId: record?.id, restoreFocus: restoreSelectionFocus, showToast,
  });
  const notes = useCardNotes({
    onClose, onDelete: () => setConfirmDelete(true), showToast,
    restoreFocus: restoreSelectionFocus,
    onSaved: saved => {
      annotation.mergeAnnotation(saved);
      textSelection.clear();
      contentRef.current?.focus({ preventScroll: true });
    },
  });
  const { requestNoteExit } = notes;
  const textSelection = useCardSelection({
    contentRef, includeLessonLead: Boolean(lesson?.lead?.ruby), annotations: annotationSnapshot, showToast,
    onNote: item => { if (!readOnly) notes.openNote(annotation.target, item.selector, item); },
    onChange: () => {
      commands.resetLookup();
      setPronunciationDetailTokenKey(null);
    },
  });
  const { selected, toolbar, captureSelection, handleContentContextMenuCapture, activateAnnotation } = textSelection;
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
    textSelection.clear();
    setCardMaskMode('off');
    if (scrollRoot) scrollRoot.scrollTop = 0;
    go();
  };

  const cardPagerBlocked = Boolean(confirmDelete || commands.hasLookup || notes.hasDraft || toolbar);
  const { onPrev, onNext } = navigation ?? {};
  useCardControls(scrollRoot, {
    previous: onPrev ? () => navigateLibraryCard(onPrev) : undefined,
    next: onNext ? () => navigateLibraryCard(onNext) : undefined,
    cycleMask: cycleCardMaskMode,
    toggleReadings,
    ...audio.shortcuts,
  }, Boolean(lesson) || tab !== 'content' || cardPagerBlocked, identity);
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

  useEffect(() => {
    onCloseRef.current = () => requestNoteExit('card');
  });

  useCardDialogKeyboard({
    restoreFocusTo, overlayScope, focusTitleOnOpen, titleRef, closeRef, backdropRef, contentRef,
    onCloseRef,
    overlayState: {
      confirmDelete, hasNote: notes.hasDraft,
      closeLookup: commands.hasLookup ? commands.closeLookup : null,
      hideToolbar: toolbar ? textSelection.hideToolbar : null,
    },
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

  const saveHighlight = async (color: AnnotationColor = 'red') => {
    if (!selected) return;
    if (await annotation.saveHighlight(selected.annotationId, selected.anchor, color)) textSelection.clearIfCurrent();
  };

  const removeHighlight = async () => {
    const id = toolbar?.annotationId;
    if (!id || !notes.canRemove(id)) return;
    if (await annotation.removeHighlight(id)) {
      notes.onRemoved(id);
      textSelection.clearIfCurrent();
    }
  };

  const openNote = () => {
    if (readOnly || !toolbar) return;
    const item = annotationSnapshot.find(entry => entry.id === toolbar.annotationId);
    notes.openNote(annotation.target, toolbar.anchor, item);
  };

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
                disabled={!selected?.range || annotationMode !== 'annotations' || isSavingAnnotation}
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

        <div ref={setScrollRoot} className="react-card-scroll" onScroll={textSelection.hideToolbar}>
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
          <CardSelectionToolbar
            toolbar={toolbar}
            contentRef={contentRef}
            lookupTriggerRef={lookupTriggerRef}
            displayTitle={displayTitle}
            generationId={generationId}
            readOnly={readOnly}
            annotationMode={annotationMode}
            isSavingAnnotation={isSavingAnnotation}
            saveHighlight={saveHighlight}
            removeHighlight={removeHighlight}
            openNote={openNote}
            openKnowledgeLookup={() => commands.openLookup(toolbar)}
            onPronunciation={setPronunciationDetailTokenKey}
            generating={commands.generating}
            onGenerate={libraryCard ? type => commands.generate(toolbar.phrase, type, textSelection.clearIfCurrent) : undefined}
            changeSelectionScope={textSelection.changeSelectionScope}
            showToast={showToast}
          />
        )}

        {notes.panel}
        {commands.panel}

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
