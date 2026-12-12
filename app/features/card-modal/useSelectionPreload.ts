import { useEffect } from 'react';

export const loadExtraControls = () => import('./SelectionExtraControls');
export const loadMenuActions = () => import('./SelectionMenuActions');
export const loadVoice = () => import('./SelectionTtsControls');
export const loadGlossary = () => import('./SelectionGlossaryInline');

export function useSelectionPreload(active: boolean, readOnly: boolean) {
  // Start the optional chunks alongside the toolbar, not one network round trip later.
  // Each control still has its own Suspense boundary and no API runs until it mounts.
  useEffect(() => {
    if (!active) return;
    const tools = [loadExtraControls(), loadVoice(), loadGlossary()];
    void Promise.allSettled(readOnly ? tools : [...tools, loadMenuActions()]);
  }, [active, readOnly]);
}
