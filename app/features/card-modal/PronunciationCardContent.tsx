import { Component, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent, ReactNode, RefObject } from 'react';
import { reportPronunciationTelemetry } from '../../lib/pronunciation/pronunciation-telemetry';
import {
  enhancePronunciationHtml,
  movePronunciationFocus,
  pronunciationTokenFromElement,
  selectPronunciationToken,
} from '../../lib/pronunciation/pronunciation-overlay';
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
import { usePronunciationPlacement } from './usePronunciationPlacement';
import { useCardPronunciation } from './useCardPronunciation';

type Props = {
  html: string;
  document?: CardDocument | null;
  annotations?: CardAnnotation[];
  cardType?: CardType;
  generationId: number | null;
  readOnly: boolean;
  /** Renders every differing reading above its word instead of on demand. */
  showReadings?: boolean;
  contentRef: RefObject<HTMLDivElement | null>;
  scrollRoot: HTMLDivElement | null;
  onCaptureSelection: (keyboard: boolean, ignoreAnnotationOverlap?: boolean) => void;
  onContentClick: (event: MouseEvent<HTMLDivElement>) => void;
  onContextMenuCapture: (event: MouseEvent<HTMLDivElement>) => void;
  requestedDetailTokenKey: string | null;
  onDetailRequestHandled: () => void;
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

type OverlayState = {
  token: PronunciationToken;
  trigger: HTMLElement;
  mode: 'tooltip' | 'popover';
};

const TOOLTIP_DELAY_MS = 250;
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
  const tokenRef = useRef<PronunciationToken[]>([]);
  const closeTimerRef = useRef<number | null>(null);
  // Escape dismisses a word's reading until the pointer leaves that word or
  // focus moves on. The body can still be re-rendered under a still pointer
  // when highlights or readings finish loading, and that fires mouseover
  // without the reader pointing again.
  const dismissedKeyRef = useRef<string | null>(null);
  const [overlay, setOverlay] = useState<OverlayState | null>(null);
  const panelRef = usePronunciationPlacement(overlay, scrollRoot);

  useEffect(() => {
    tokenRef.current = tokens;
  }, [tokens]);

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

  useEffect(() => () => {
    if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
  }, []);

  useEffect(() => {
    if (!overlay) return undefined;
    reportPronunciationTelemetry({
      eventType: 'token',
      uiSurface: 'card-modal',
      tokenSource: overlay.token.source,
      tokenStatus: overlay.token.status,
      outcome: 'open',
    });
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest('.pronunciation-token, .pronunciation-popover')) setOverlay(null);
    };
    // Keyboard focus can move the reader before Enter but dispatch its scroll afterwards.
    const initialTop = scrollRoot?.scrollTop;
    const initialLeft = scrollRoot?.scrollLeft;
    const onScroll = () => {
      if (scrollRoot?.scrollTop !== initialTop || scrollRoot?.scrollLeft !== initialLeft) setOverlay(null);
    };
    // Escape must dismiss the overlay, never the surrounding card modal. The
    // modal's own handler guards on event.target, which cannot see a hover
    // tooltip: hovering never moves focus, so the target stays outside the
    // popover and the guard misses. Owning Escape here — in capture, before
    // the modal's document listener — keeps dismissal with the open state.
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      const { trigger } = overlay;
      dismissedKeyRef.current = overlay.token.tokenKey;
      setOverlay(null);
      if (overlay.mode === 'popover' && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onEscape, true);
    scrollRoot?.addEventListener('scroll', onScroll);
    reportPronunciationTelemetry({ eventType: 'lifecycle', uiSurface: 'card-modal', resource: 'listener', outcome: 'start' });
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onEscape, true);
      scrollRoot?.removeEventListener('scroll', onScroll);
      reportPronunciationTelemetry({ eventType: 'lifecycle', uiSurface: 'card-modal', resource: 'listener', outcome: 'end' });
    };
  }, [overlay, scrollRoot]);

  const cancelClose = () => {
    if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
  };

  const dismissForSelection = () => {
    // Hover or focus may have queued a tooltip before the toolbar took over.
    cancelClose();
    setOverlay(null);
  };

  const scheduleClose = () => {
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => {
      setOverlay((current) => current?.mode === 'tooltip' ? null : current);
    }, 140);
  };

  const openOverlay = (element: HTMLElement, mode: OverlayState['mode']) => {
    const compact = pronunciationTokenFromElement(element);
    if (!compact) return;
    const token = tokenRef.current.find((item) => item.tokenKey === compact.tokenKey) || compact;
    cancelClose();
    const open = () => {
      if (element.isConnected) setOverlay({ token, trigger: element, mode });
    };
    if (mode === 'tooltip') {
      closeTimerRef.current = window.setTimeout(open, TOOLTIP_DELAY_MS);
    } else {
      open();
    }
  };

  useEffect(() => {
    if (!requestedDetailTokenKey || !contentRef.current) return;
    const element = Array.from(contentRef.current.querySelectorAll<HTMLElement>('.pronunciation-token'))
      .find((item) => item.dataset.pronunciationTokenKey === requestedDetailTokenKey);
    if (element) openOverlay(element, 'popover');
    onDetailRequestHandled();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- handles each detail request once; the handlers are recreated every render
  }, [requestedDetailTokenKey, tokens.length]);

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
        ref={(node) => { contentRef.current = node; }}
        className={`react-card-markdown${showReadings ? ' show-readings' : ''}`}
        data-testid="react-card-content"
        tabIndex={0}
        aria-label="学习卡片正文，可选择文字后操作"
        onMouseUp={(event) => {
          if (event.button !== 0) return;
          if (window.getSelection()?.isCollapsed === false) dismissForSelection();
          onCaptureSelection(false);
        }}
        onClick={onContentClick}
        onMouseOver={(event) => {
          const token = (event.target as HTMLElement).closest<HTMLElement>('.pronunciation-token');
          if (!token || (event.relatedTarget instanceof Node && token.contains(event.relatedTarget))) return;
          if (token.dataset.pronunciationTokenKey === dismissedKeyRef.current) return;
          if (window.getSelection() && !window.getSelection()?.isCollapsed) return;
          openOverlay(token, 'tooltip');
        }}
        onMouseOut={(event) => {
          const token = (event.target as HTMLElement).closest<HTMLElement>('.pronunciation-token');
          if (!token || (event.relatedTarget instanceof Node && token.contains(event.relatedTarget))) return;
          if (token.dataset.pronunciationTokenKey === dismissedKeyRef.current) dismissedKeyRef.current = null;
          scheduleClose();
        }}
        onFocus={(event) => {
          const token = (event.target as HTMLElement).closest<HTMLElement>('.pronunciation-token');
          if (token && token.dataset.pronunciationTokenKey !== dismissedKeyRef.current) openOverlay(token, 'tooltip');
        }}
        onBlur={(event) => {
          const token = (event.target as HTMLElement).closest<HTMLElement>('.pronunciation-token');
          if (token?.dataset.pronunciationTokenKey === dismissedKeyRef.current) dismissedKeyRef.current = null;
        }}
        onKeyDown={(event) => {
          const token = (event.target as HTMLElement).closest<HTMLElement>('.pronunciation-token');
          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
            event.preventDefault();
            window.requestAnimationFrame(() => {
              if (token) selectPronunciationToken(token);
              onCaptureSelection(true, Boolean(token));
            });
            dismissForSelection();
            return;
          }
          if (!token) return;
          if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
            event.preventDefault();
            movePronunciationFocus(contentRef.current || event.currentTarget, token, event.key);
            return;
          }
          if (['Enter', ' '].includes(event.key)) {
            event.preventDefault();
            openOverlay(token, 'popover');
          }
        }}
        onDoubleClick={(event) => {
          const token = (event.target as HTMLElement).closest<HTMLElement>('.pronunciation-token');
          if (!token || !selectPronunciationToken(token)) return;
          event.preventDefault();
          onCaptureSelection(true, true);
          dismissForSelection();
        }}
        onContextMenuCapture={(event) => { dismissForSelection(); onContextMenuCapture(event); }}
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
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
          onMouseDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setOverlay(null);
            }
          }}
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
              onSaved={() => setOverlay(null)}
              onToast={onToast}
            />
          )}
        </div>
      )}
    </div>
  );
}
