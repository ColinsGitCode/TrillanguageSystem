import { useEffect, useEffectEvent } from 'react';

type Action = () => void;

export type CardControls = {
  previous?: Action;
  next?: Action;
  playNormal?: Action;
  playSlow?: Action;
  playEnglish?: Action;
  toggleReadings?: Action;
  cycleMask?: Action;
  toggleShadowLoop?: Action;
  toggleMark?: Action;
};

const keys = new Map<string, keyof CardControls>([
  ['arrowleft', 'previous'], ['arrowright', 'next'], [' ', 'playNormal'],
  ['s', 'playSlow'], ['e', 'playEnglish'], ['r', 'toggleReadings'],
  ['h', 'cycleMask'], ['l', 'toggleShadowLoop'], ['m', 'toggleMark'],
]);
export const reservedCardTargets = [
  'input', 'textarea', 'select', '[contenteditable]:not([contenteditable="false"])',
  '[role="tablist"]', '[role="menu"]', '[role="slider"]', '[role="toolbar"]',
  '.manual-tag-dialog', '.pronunciation-popover', '.csa-gen-menu', '.card-selection-toolbar', '.note-exit-confirm',
].join(', ');

export function useCardControls(actions: CardControls, disabled: boolean) {
  const handleKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (window.getSelection()?.isCollapsed === false) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest(reservedCardTargets) || (event.key === ' ' && target?.closest('button, a'))) return;
    const key = keys.get(event.key.toLowerCase());
    if (!key || (event.repeat && key !== 'previous' && key !== 'next')) return;
    const action = actions[key];
    if (!action) return;
    event.preventDefault();
    action();
  });

  useEffect(() => {
    if (disabled) return;
    const onKeyDown = (event: KeyboardEvent) => handleKey(event);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [disabled]);
}
