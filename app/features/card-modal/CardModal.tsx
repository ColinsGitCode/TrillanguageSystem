import { useOverlayScope } from '../../components/overlays/OverlayScope';
import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { cardsApi, type AnnotationColor } from '../../lib/cards/cards-api';
import type { CardModalNavigation, ReaderSelection } from '../../lib/cards/types';
import { DialogSurface } from '../../components/overlays';
import { useCardSource } from './useCardSource';
import { CardModalHeader, useCardHeaderRefs, type CardTab } from './CardModalHeader';
import { useCardReadingView } from './useCardReadingView';
import { CardSelectionToolbar } from './CardSelectionToolbar';
import { useCardSelection } from './useCardSelection';
import { useSelectionCommands } from './useSelectionCommands';
import { useCardDialogKeyboard } from './useCardDialogKeyboard';
import { CardReadingBody } from './CardReadingBody';
import { useCardControls } from './useCardControls';
import { useCardAnnotations } from './useCardAnnotations';
import { useCardNotes } from './useCardNotes';
import { useCardAudio } from './useCardAudio';
import '../../styles/card-modal.css';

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
    identity, audioUrl, loading, failed,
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
  const { selected, toolbar } = textSelection;
  const view = useCardReadingView(readingsKind, backdropRef);
  const { toggleReadings, cycleMask } = view;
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
            <CardReadingBody
              active={tab === 'content'}
              source={source}
              view={view}
              selection={textSelection}
              audio={audio}
              renderedHtml={renderedHtml}
              annotations={annotationSnapshot}
              contentRef={contentRef}
              scrollRoot={scrollRoot}
              requestedDetailTokenKey={pronunciationDetailTokenKey}
              onDetailRequestHandled={() => setPronunciationDetailTokenKey(null)}
              showToast={showToast}
            />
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
