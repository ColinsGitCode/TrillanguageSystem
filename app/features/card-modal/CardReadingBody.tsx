import { lazy, Suspense, useCallback, useEffect, type RefObject } from 'react';
import type { CardAnnotation } from '../../lib/cards/cards-api';
import { markUiInteractionEnd } from '../../lib/performance';
import type { useCardAudio } from './useCardAudio';
import type { useCardReadingView } from './useCardReadingView';
import type { useCardSelection } from './useCardSelection';
import type { useCardSource } from './useCardSource';
import { useCardReaderCanary } from './useCardReaderCanary';

const DeferredLessonCardLead = lazy(() => import('./LessonCardParts').then((m) => ({ default: m.LessonCardLead })));
const DeferredCardSummaryStrip = lazy(async () => {
  const module = await import('./CardSummaryStrip');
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
  source: Pick<ReturnType<typeof useCardSource>,
    'identity' | 'generationId' | 'libraryCard' | 'lesson' | 'readOnly' | 'summary' | 'grammarSummary' | 'outline'>;
  audio: Pick<ReturnType<typeof useCardAudio>, 'playAudioButton' | 'prefetchExampleAudio' | 'shadowLoop' | 'toggleShadowLoop'>;
  view: Pick<ReturnType<typeof useCardReadingView>, 'maskMode' | 'showReadings'>;
  selection: Pick<ReturnType<typeof useCardSelection>, 'captureSelection' | 'handleContentContextMenuCapture' | 'activateAnnotation'>;
  active: boolean;
  renderedHtml: string;
  annotations: CardAnnotation[];
  contentRef: RefObject<HTMLDivElement | null>;
  scrollRoot: HTMLDivElement | null;
  requestedDetailTokenKey: string | null;
  onDetailRequestHandled: () => void;
  showToast: (message: string) => void;
};

export function CardReadingBody({
  source, audio, view, selection, active, renderedHtml, annotations, contentRef, scrollRoot,
  requestedDetailTokenKey, onDetailRequestHandled, showToast,
}: Props) {
  const { lesson, libraryCard, generationId, readOnly, summary, grammarSummary, outline } = source;
  const { showReadings, maskMode } = view;
  const { captureSelection, handleContentContextMenuCapture, activateAnnotation } = selection;
  const cardReaderCanary = useCardReaderCanary(generationId, libraryCard?.cardType);
  const getContentRoot = useCallback(() => contentRef.current, [contentRef]);

  useEffect(() => {
    if (!active || !renderedHtml) return;
    let frame = 0;
    const ready = () => {
      if (!contentRef.current?.textContent) { frame = requestAnimationFrame(ready); return; }
      frame = requestAnimationFrame(() => markUiInteractionEnd('card-modal-open'));
    };
    frame = requestAnimationFrame(ready);
    return () => cancelAnimationFrame(frame);
  }, [active, contentRef, renderedHtml]);

  if (!active || !renderedHtml) return null;

  const handleContentClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('.audio-btn');
    if (button) {
      audio.playAudioButton(button);
      return;
    }
    const marker = (event.target as HTMLElement).closest<HTMLElement>('[data-annotation-id]');
    if (marker?.dataset.annotationId) activateAnnotation(marker.dataset.annotationId);
  };

  const plainCardContent = (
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
  );

  const cardContent = lesson ? plainCardContent : (
    <Suspense fallback={plainCardContent}>
      <DeferredPronunciationCardContent
        key={source.identity}
        html={renderedHtml}
        document={cardReaderCanary.data?.canary.document || null}
        annotations={annotations}
        cardType={libraryCard?.cardType}
        generationId={generationId ? Number(generationId) : null}
        readOnly={readOnly}
        showReadings={showReadings}
        contentRef={contentRef}
        scrollRoot={scrollRoot}
        onCaptureSelection={captureSelection}
        onContentClick={handleContentClick}
        onContextMenuCapture={handleContentContextMenuCapture}
        requestedDetailTokenKey={requestedDetailTokenKey}
        onDetailRequestHandled={onDetailRequestHandled}
        onToast={showToast}
      />
    </Suspense>
  );

  // Summaries and related examples stay outside the annotation text projection.
  return (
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
            <DeferredCardSummaryStrip key={source.identity} summary={summary} showReadings={showReadings} generationId={generationId ? Number(generationId) : null} />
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
  );
}
