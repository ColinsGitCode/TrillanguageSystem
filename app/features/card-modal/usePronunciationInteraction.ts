import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import type { HTMLAttributes, MouseEvent, RefObject } from 'react';
import { reportPronunciationTelemetry } from '../../lib/pronunciation/pronunciation-telemetry';
import {
  movePronunciationFocus,
  pronunciationTokenFromElement,
  selectPronunciationToken,
} from '../../lib/pronunciation/pronunciation-overlay';
import type { PronunciationToken } from '../../lib/pronunciation/pronunciation-overlay';
import { usePronunciationPlacement } from './usePronunciationPlacement';

export type InteractionOptions = {
  contentRef: RefObject<HTMLDivElement | null>;
  scrollRoot: HTMLDivElement | null;
  onCaptureSelection: (keyboard: boolean, ignoreAnnotationOverlap?: boolean) => void;
  onContextMenuCapture: (event: MouseEvent<HTMLDivElement>) => void;
  requestedDetailTokenKey: string | null;
  onDetailRequestHandled: () => void;
};

type OverlayState = {
  token: PronunciationToken;
  trigger: HTMLElement;
  mode: 'tooltip' | 'popover';
};

const TOOLTIP_DELAY_MS = 250;

function wordAt(target: EventTarget) {
  return target instanceof Element ? target.closest<HTMLElement>('.pronunciation-token') : null;
}

export function usePronunciationInteraction({
  tokens, contentRef, scrollRoot, onCaptureSelection, onContextMenuCapture: captureContextMenu,
  requestedDetailTokenKey, onDetailRequestHandled,
}: InteractionOptions & { tokens: PronunciationToken[] }) {
  const timerRef = useRef<number | null>(null);
  // Escape dismisses a word's reading until the pointer leaves that word or
  // focus moves on. The body can still be re-rendered under a still pointer
  // when highlights or readings finish loading, and that fires mouseover
  // without the reader pointing again.
  const dismissedKeyRef = useRef<string | null>(null);
  const [overlay, setOverlay] = useState<OverlayState | null>(null);
  const panelRef = usePronunciationPlacement(overlay, scrollRoot);

  const cancelTimer = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);
  useEffect(() => cancelTimer, [cancelTimer]);

  const dismiss = () => {
    cancelTimer();
    setOverlay(null);
  };
  const scheduleClose = () => {
    cancelTimer();
    if (overlay?.mode !== 'tooltip') return;
    timerRef.current = window.setTimeout(() => {
      setOverlay(current => current?.mode === 'tooltip' ? null : current);
    }, 140);
  };

  const openOverlay = (element: HTMLElement, mode: OverlayState['mode']) => {
    // Only an explicit action can replace an open correction editor.
    if (mode === 'tooltip' && overlay?.mode === 'popover') return;
    const compact = pronunciationTokenFromElement(element);
    if (!compact) return;
    const token = tokens.find(item => item.tokenKey === compact.tokenKey) || compact;
    cancelTimer();
    const open = () => {
      if (contentRef.current?.contains(element)) setOverlay({ token, trigger: element, mode });
    };
    if (mode === 'tooltip') timerRef.current = window.setTimeout(open, TOOLTIP_DELAY_MS);
    else open();
  };

  const showDetail = useEffectEvent((key: string) => {
    const element = contentRef.current?.querySelector<HTMLElement>(
      '.pronunciation-token[data-pronunciation-token-key="' + CSS.escape(key) + '"]'
    );
    if (element) openOverlay(element, 'popover');
    onDetailRequestHandled();
  });
  useEffect(() => {
    if (requestedDetailTokenKey) showDetail(requestedDetailTokenKey);
  }, [requestedDetailTokenKey]);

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
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      cancelTimer();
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
  }, [overlay, scrollRoot, cancelTimer]);

  const contentEvents: HTMLAttributes<HTMLDivElement> = {
    onMouseUp(event) {
      if (event.button !== 0) return;
      if (window.getSelection()?.isCollapsed === false) dismiss();
      onCaptureSelection(false);
    },
    onMouseOver(event) {
      const token = wordAt(event.target);
      if (!token || (event.relatedTarget instanceof Node && token.contains(event.relatedTarget))) return;
      if (token.dataset.pronunciationTokenKey === dismissedKeyRef.current) return;
      if (window.getSelection()?.isCollapsed === false) return;
      openOverlay(token, 'tooltip');
    },
    onMouseOut(event) {
      const token = wordAt(event.target);
      if (!token || (event.relatedTarget instanceof Node && token.contains(event.relatedTarget))) return;
      if (token.dataset.pronunciationTokenKey === dismissedKeyRef.current) dismissedKeyRef.current = null;
      scheduleClose();
    },
    onFocus(event) {
      const token = wordAt(event.target);
      if (token && token.dataset.pronunciationTokenKey !== dismissedKeyRef.current) openOverlay(token, 'tooltip');
    },
    onBlur(event) {
      const token = wordAt(event.target);
      if (!token) return;
      if (token.dataset.pronunciationTokenKey === dismissedKeyRef.current) dismissedKeyRef.current = null;
      scheduleClose();
    },
    onKeyDown(event) {
      if (event.nativeEvent.isComposing) return;
      const token = wordAt(event.target);
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault();
        window.requestAnimationFrame(() => {
          if (!contentRef.current || (token && !contentRef.current.contains(token))) return;
          if (token) selectPronunciationToken(token);
          onCaptureSelection(true, Boolean(token));
        });
        dismiss();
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
    },
    onDoubleClick(event) {
      const token = wordAt(event.target);
      if (!token || !selectPronunciationToken(token)) return;
      event.preventDefault();
      onCaptureSelection(true, true);
      dismiss();
    },
    onContextMenuCapture(event) { dismiss(); captureContextMenu(event); },
  };
  return { overlay, panelRef, cancelTimer, scheduleClose, dismiss, contentEvents };
}
