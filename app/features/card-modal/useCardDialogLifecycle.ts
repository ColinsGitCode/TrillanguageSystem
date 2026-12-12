import { useEffect, useEffectEvent, useLayoutEffect, type RefObject } from 'react';
import type { useOverlayScope } from '../../components/overlays/OverlayScope';
import { focusableElements, isolateDialogBackground } from '../../components/overlays/focus-management';

type Options = {
  overlayScope: ReturnType<typeof useOverlayScope>;
  focusTitleOnOpen: boolean;
  titleRef: RefObject<HTMLHeadingElement | null>;
  closeRef: RefObject<HTMLButtonElement | null>;
  backdropRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  dismissConfirmation: (() => void) | null;
  hasNote: boolean;
  closeLookup: (() => void) | null;
  hideToolbar: (() => void) | null;
  onRequestClose: () => void;
};

export function useCardDialogLifecycle({
  overlayScope: { native, closeGuard }, focusTitleOnOpen, titleRef, closeRef, backdropRef, contentRef,
  dismissConfirmation, hasNote, closeLookup, hideToolbar, onRequestClose,
}: Options) {
  const requestClose = dismissConfirmation ?? onRequestClose;
  const escape = (target: Element | null) => {
    if (dismissConfirmation) return dismissConfirmation();
    if (closeLookup) return closeLookup();
    if (hasNote && !target?.closest('.card-selection-toolbar')) return onRequestClose();
    if (hideToolbar) {
      hideToolbar();
      contentRef.current?.focus({ preventScroll: true });
      return;
    }
    onRequestClose();
  };

  // Native cancel can arrive without a keydown, including while Delete is pending.
  const handleCancel = useEffectEvent(() => escape(document.activeElement));
  useLayoutEffect(() => {
    if (!closeGuard) return;
    closeGuard.current = () => handleCancel();
    return () => { closeGuard.current = null; };
  }, [closeGuard]);

  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    // Nested confirmations handle their own Tab and Escape.
    if (event.defaultPrevented || dismissConfirmation) return;
    const target = event.target instanceof Element ? event.target : null;
    if (event.key === 'Escape') {
      if (target?.closest('.csa-gen-menu, .manual-tag-dialog, .pronunciation-popover')) return;
      if (!closeLookup && target?.closest('.csa-tts-language')) return;
      event.preventDefault();
      escape(target);
      return;
    }
    if (native || event.key !== 'Tab') return;
    const dialog = closeRef.current?.closest<HTMLElement>('[role="dialog"]');
    if (!dialog) return;
    const focusable = focusableElements(dialog).filter(node => node.tabIndex >= 0);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || (focusTitleOnOpen && active === titleRef.current))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  });

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    if (!native) document.body.style.overflow = 'hidden';
    (focusTitleOnOpen ? titleRef.current : closeRef.current)?.focus();
    const restore = !native && backdropRef.current ? isolateDialogBackground(backdropRef.current) : null;
    const onKeyDown = (event: KeyboardEvent) => handleKeyDown(event);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (!native) document.body.style.overflow = previousOverflow;
      restore?.();
    };
  }, [native, focusTitleOnOpen, titleRef, closeRef, backdropRef]);

  return requestClose;
}
