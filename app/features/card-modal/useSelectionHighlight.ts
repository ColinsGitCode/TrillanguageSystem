import { useLayoutEffect, useState } from 'react';
import { resolveAnchor } from '../../lib/annotations/annotation-anchor.mjs';
import { supportsHighlights } from '../../lib/platform/capabilities';
import type { CardTextSelection } from './selection';

const NAME = 'three-lans-active-selection';

export function useSelectionHighlight(selection: CardTextSelection) {
  const [restored, setRestored] = useState<{ occurrence: number; range: Range | null } | null>(null);
  const visible = restored?.occurrence === selection.occurrence ? restored.range : selection.range;

  useLayoutEffect(() => {
    const { range, root, anchor, occurrence } = selection;
    if (!range) return;
    let current: Range | null = range;
    let text = range.toString();

    // The reader can replace the selected nodes before the toolbar chunk
    // arrives or while a menu is open. Only the display range changes.
    const restore = () => {
      if (!root.isConnected) return;
      if (current && !current.collapsed && root.contains(current.commonAncestorContainer)
        && current.toString() === text) return;
      const next = anchor ? resolveAnchor(root, anchor, { allowQuoteOnly: false }).range : null;
      if (next === current) return;
      current = next;
      text = next?.toString() ?? '';
      setRestored({ occurrence, range: next });
    };
    restore();
    const observer = new MutationObserver(restore);
    observer.observe(root, { subtree: true, childList: true, characterData: true });
    return () => observer.disconnect();
  }, [selection]);

  useLayoutEffect(() => {
    if (!visible || !supportsHighlights() || !visible.commonAncestorContainer.isConnected || visible.collapsed) return;
    const highlight = new Highlight(visible.cloneRange());
    CSS.highlights.set(NAME, highlight);
    return () => {
      if (CSS.highlights.get(NAME) === highlight) CSS.highlights.delete(NAME);
    };
  }, [visible]);

  return visible;
}
