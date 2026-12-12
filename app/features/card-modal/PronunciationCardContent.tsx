import { Component, useEffect, useMemo } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { reportPronunciationTelemetry } from '../../lib/pronunciation/pronunciation-telemetry';
import { enhancePronunciationHtml } from '../../lib/pronunciation/pronunciation-overlay';
import type { PronunciationToken } from '../../lib/pronunciation/pronunciation-overlay';
import {
  isKatakanaLoanwordCandidate,
  pronunciationBasicForm,
  pronunciationForeignOrigin,
  ORIGIN_TIER_LABEL,
} from '../../lib/pronunciation/pronunciation-token-details';
import type { CardDocument } from '../../lib/cards/card-document';
import type { CardAnnotation } from '../../lib/cards/cards-api';
import type { CardType } from '../../lib/cards/types';
import { CardReaderV3 } from './CardReaderV3';
import { PronunciationEditor } from './PronunciationEditor';
import { usePronunciationInteraction, type InteractionOptions } from './usePronunciationInteraction';
import { useCardPronunciation } from './useCardPronunciation';

type Props = InteractionOptions & {
  html: string;
  document?: CardDocument | null;
  annotations?: CardAnnotation[];
  cardType?: CardType;
  generationId: number | null;
  readOnly: boolean;
  /** Renders every differing reading above its word instead of on demand. */
  showReadings?: boolean;
  onContentClick: (event: MouseEvent<HTMLDivElement>) => void;
  onToast: (message: string) => void;
};

class CanaryBoundary extends Component<{ fallback: ReactNode; resetKey: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error('Card Reader v3 Canary fell back to v2', error);
  }

  componentDidUpdate(previous: Readonly<{ resetKey: string }>) {
    if (previous.resetKey !== this.props.resetKey && this.state.failed) this.setState({ failed: false });
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

const NO_TOKENS: PronunciationToken[] = [];

export function PronunciationCardContent({
  html,
  document: cardDocument = null,
  annotations = [],
  cardType = 'trilingual',
  generationId,
  readOnly,
  showReadings = false,
  contentRef,
  scrollRoot,
  onCaptureSelection,
  onContentClick,
  onContextMenuCapture,
  requestedDetailTokenKey,
  onDetailRequestHandled,
  onToast,
}: Props) {
  const pronunciationQuery = useCardPronunciation(generationId);
  const tokens = pronunciationQuery.data?.tokens || NO_TOKENS;
  const { overlay, panelRef, cancelTimer, scheduleClose, dismiss, contentEvents } = usePronunciationInteraction({
    tokens, contentRef, scrollRoot, onCaptureSelection, onContextMenuCapture,
    requestedDetailTokenKey, onDetailRequestHandled,
  });

  useEffect(() => {
    const pronunciation = pronunciationQuery.data;
    if (!pronunciation) return;
    const status: 'ready' | 'partial' | 'stale' | 'error' = ['ready', 'partial', 'stale'].includes(pronunciation.document.status)
      ? pronunciation.document.status as 'ready' | 'partial' | 'stale'
      : 'error';
    reportPronunciationTelemetry({ eventType: 'state', uiSurface: 'card-modal', requestKind: 'pronunciation', outcome: status });
    if (pronunciation.tokens.some((token) => token.source === 'legacy-ruby')) {
      reportPronunciationTelemetry({ eventType: 'state', uiSurface: 'card-modal', requestKind: 'pronunciation', outcome: 'legacy-hit' });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- reports once per pronunciation revision
  }, [pronunciationQuery.data?.document?.revision]);

  // React 19 rewrites innerHTML whenever the dangerouslySetInnerHTML object is
  // new, even when its string is identical. Built inline, every overlay open or
  // close replaced the whole card body: the focused word was destroyed (Enter
  // dropped focus to <body>), and a word re-created under a still pointer fired
  // mouseover, reopening a tooltip just dismissed with Escape. It also re-parsed
  // the whole card on every hover.
  const contentHtml = useMemo(() => enhancePronunciationHtml(html, tokens), [html, tokens]);
  const contentMarkup = useMemo(() => ({ __html: contentHtml }), [contentHtml]);
  const legacySurface = <div dangerouslySetInnerHTML={contentMarkup} />;
  const canaryResetKey = `${generationId || 0}:${cardDocument?.version || 'v2'}`;
  const overlayBasicForm = overlay ? pronunciationBasicForm(overlay.token) : null;
  const overlayForeignOrigin = overlay ? pronunciationForeignOrigin(overlay.token) : null;
  const overlayNeedsOrigin = Boolean(overlay && isKatakanaLoanwordCandidate(overlay.token) && !overlayForeignOrigin);
  return (
    <div className="pronunciation-card-content-shell">
      <div
        ref={contentRef}
        className={`react-card-markdown${showReadings ? ' show-readings' : ''}`}
        data-testid="react-card-content"
        tabIndex={0}
        aria-label="学习卡片正文，可选择文字后操作"
        {...contentEvents}
        onClick={onContentClick}
      >
        {cardDocument ? (
          <CanaryBoundary fallback={legacySurface} resetKey={canaryResetKey}>
            <CardReaderV3
              document={cardDocument}
              cardType={cardType}
              annotations={annotations}
              pronunciationTokens={tokens}
            />
          </CanaryBoundary>
        ) : legacySurface}
      </div>
      {overlay && (
        <div
          className={`pronunciation-popover is-${overlay.mode}`}
          role={overlay.mode === 'tooltip' ? 'tooltip' : 'dialog'}
          aria-label={overlay.mode === 'tooltip' ? '日语读音' : '读音详情'}
          ref={panelRef}
          onMouseEnter={cancelTimer}
          onMouseLeave={scheduleClose}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <div className="pronunciation-popover-heading">
            <strong>{overlay.token.surface}</strong>
            <span className={overlay.token.status === 'accepted' ? 'is-accepted' : 'is-unresolved'}>{overlay.token.readingHiragana || '读音待确认'}</span>
          </div>
          {(overlayBasicForm || overlayForeignOrigin || overlayNeedsOrigin) && (
            <dl className="pronunciation-token-details">
              {overlayBasicForm && <><dt>辞书形</dt><dd>{overlayBasicForm}</dd></>}
              {overlayForeignOrigin && (
                <>
                  {/* A pending candidate is never worded like a confirmed
                      source; the tier badge carries that distinction. */}
                  <dt>{overlayForeignOrigin.tier === 'pending' ? 'AI 候选' : `${overlayForeignOrigin.language}来源`}</dt>
                  <dd>
                    {overlayForeignOrigin.term}
                    <small className="pronunciation-origin-tier" data-tier={overlayForeignOrigin.tier}>
                      {ORIGIN_TIER_LABEL[overlayForeignOrigin.tier]}
                    </small>
                  </dd>
                </>
              )}
              {overlayNeedsOrigin && <><dt>外语来源</dt><dd className="is-unresolved">待确认</dd></>}
            </dl>
          )}
          {overlay.mode === 'tooltip' ? (
            <p className="pronunciation-tooltip-meta">{overlay.token.unitKind === 'word' ? '词语读音' : '汉字读音'} · {overlay.token.source === 'manual' ? '人工确认' : '系统分析'}</p>
          ) : (
            <PronunciationEditor
              key={overlay.token.tokenKey}
              token={overlay.token}
              document={pronunciationQuery.data?.document}
              generationId={generationId}
              readOnly={readOnly}
              foreignOrigin={overlayForeignOrigin}
              needsOrigin={overlayNeedsOrigin}
              onSaved={dismiss}
              onToast={onToast}
            />
          )}
        </div>
      )}
    </div>
  );
}
