import { useEffect } from 'react';
import type { useOverlayScope } from '../../components/overlays/OverlayScope';
import { isolateDialogBackground } from '../../components/overlays/focus-management';
import type { useExclusiveAudio } from '../../lib/audio/exclusive-audio';

type ElementRef<T> = { readonly current: T | null };

type CardDialogKeyboardOptions = {
  restoreFocusTo: HTMLElement | null;
  overlayScope: ReturnType<typeof useOverlayScope>;
  focusTitleOnOpen: boolean;
  titleRef: ElementRef<HTMLHeadingElement>;
  closeRef: ElementRef<HTMLButtonElement>;
  backdropRef: ElementRef<HTMLDivElement>;
  contentRef: ElementRef<HTMLDivElement>;
  lookupTriggerRef: ElementRef<HTMLButtonElement>;
  overlayStateRef: { readonly current: { toolbar: unknown; confirmDelete: boolean; knowledgeDraft: unknown; noteDraft: unknown } };
  onCloseRef: { readonly current: () => void };
  setKnowledgeDraft: (draft: null) => void;
  setToolbar: (toolbar: null) => void;
  cardAudio: Pick<ReturnType<typeof useExclusiveAudio>, 'stop'>;
};

/**
 * The card dialog while it is open: initial focus, body scroll lock and
 * background isolation, the Escape order (nested panels and the toolbar close
 * before the card), the Tab trap, and focus restoration on close.
 */
export function useCardDialogKeyboard({
  restoreFocusTo, overlayScope, focusTitleOnOpen, titleRef, closeRef, backdropRef, contentRef,
  lookupTriggerRef, overlayStateRef, onCloseRef, setKnowledgeDraft, setToolbar, cardAudio,
}: CardDialogKeyboardOptions) {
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
}
