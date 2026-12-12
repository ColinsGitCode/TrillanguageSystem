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
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { cardsApi, type AnnotationColor } from '../../lib/cards/cards-api';
import type { CardModalNavigation, ReaderSelection } from '../../lib/cards/types';
import { DialogSurface } from '../../components/overlays';
import { markUiInteractionEnd } from '../../lib/performance';
import { useCardSource } from './useCardSource';
import { CardModalHeader, useCardHeaderRefs, type CardTab } from './CardModalHeader';
import { useCardReadingView } from './useCardReadingView';
import { CardSelectionToolbar } from './CardSelectionToolbar';
import { useCardSelection } from './useCardSelection';
import { useSelectionCommands } from './useSelectionCommands';
import { useCardDialogKeyboard } from './useCardDialogKeyboard';
import { useCardReaderCanary } from './useCardReaderCanary';
import { useCardControls } from './useCardControls';
import { useCardAnnotations } from './useCardAnnotations';
import { useCardNotes } from './useCardNotes';
import { useCardAudio } from './useCardAudio';
import '../../styles/card-modal.css';

const DeferredLessonCardLead = lazy(() => import('./LessonCardNav').then((m) => ({ default: m.LessonCardLead })));
const DeferredLessonCardPager = lazy(() => import('./LessonCardNav').then((m) => ({ default: m.LessonCardPager })));
const DeferredIntelPanel = lazy(async () => {
  const module = await import('./IntelPanel');
  return { default: module.IntelPanel };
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
  const source = useCardSource(selection, requestedReadOnly);
  const {
    lesson, libraryCard, markdown, record, generationId, readOnly, readingsKind, displayTitle,
    summary, grammarSummary, outline, identity, audioUrl, loading, failed,
  } = source;
  const onCloseRef = useRef(onClose);
  const overlayScope = useOverlayScope();
  const backdropRef = useRef<HTMLDivElement>(null);
  const tabsId = useId();
  const header = useCardHeaderRefs();
  const { closeRef, titleRef } = header;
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
  const [tab, setTab] = useState<CardTab>('content');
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
  const view = useCardReadingView(readingsKind, backdropRef);
  const { showReadings, toggleReadings, maskMode, cycleMask } = view;
  const cardReaderCanary = useCardReaderCanary(generationId, libraryCard?.cardType);
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const audio = useCardAudio({ identity, audioUrl, scrollRoot, lesson, showToast });
  const navigateLibraryCard = (go: () => void) => {
    if (!notes.prepareNavigation()) return;
    audio.stopPlayback();
    textSelection.clear();
    view.resetLibraryMask();
    if (scrollRoot) scrollRoot.scrollTop = 0;
    go();
  };

  const cardPagerBlocked = Boolean(confirmDelete || commands.hasLookup || notes.hasDraft || toolbar);
  const { onPrev, onNext } = navigation ?? {};
  useCardControls(scrollRoot, {
    previous: onPrev ? () => navigateLibraryCard(onPrev) : undefined,
    next: onNext ? () => navigateLibraryCard(onNext) : undefined,
    cycleMask,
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
      header.moreRef.current?.focus({ preventScroll: true });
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
      <section
        className="react-card-modal"
        data-lesson-card={lesson ? '' : undefined}
        data-has-pager={!lesson && navigation && tab === 'content' ? '' : undefined}
        {...view.attributes}
        role={overlayScope.native ? undefined : 'dialog'}
        aria-modal={overlayScope.native ? undefined : true}
        aria-labelledby="react-card-title"
      >
        <CardModalHeader
          refs={header}
          source={source}
          baseName={selection.baseName}
          recordId={record?.id}
          view={view}
          tabsId={tabsId}
          tab={tab}
          setTab={setTab}
          canHighlight={Boolean(selected?.range) && annotationMode === 'annotations'}
          isSavingAnnotation={isSavingAnnotation}
          onHighlight={() => void saveHighlight()}
          onDelete={() => requestNoteExit('delete')}
          onClose={() => requestNoteExit('card')}
          showToast={showToast}
        />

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
                {maskMode !== 'off' && (
                  <p className="lesson-card-tools-hint">
                    {maskMode === 'zh' ? '中文已遮住，点一下灰条就能看（快捷键 H 切换）。' : '日语已遮住，看提示开口说或点朗读盲听，点灰条核对（快捷键 H 切换）。'}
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
                cycleMask,
                toggleMark: lesson.mark ? () => header.markRef.current?.click() : undefined,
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
