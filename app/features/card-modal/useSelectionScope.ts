import { useLayoutEffect, useRef } from 'react';
import { restoreSelectionRange, type CardTextSelection, type SelectionScope } from './selection';

export type ApplySelectionScope = (scope: SelectionScope, range: Range) => void;

export function useSelectionScope(
  selection: CardTextSelection,
  apply: ApplySelectionScope,
  showToast: (message: string) => void,
) {
  // A request belongs to one visible toolbar. Escape, scrolling, or a new
  // capture can dismiss it while the optional segmenter is downloading.
  const latest = useRef(0);
  useLayoutEffect(() => () => { latest.current++; }, [selection]);

  return async (scope: SelectionScope) => {
    const request = ++latest.current;
    const { root, originalAnchor } = selection;
    const module = scope === 'original' ? null : await import('./selection-scope.mjs').catch(() => null);
    if (request !== latest.current || !root.isConnected) return;
    if (scope !== 'original' && !module) {
      showToast('选区范围加载失败，请刷新页面后重试');
      return;
    }
    const original = restoreSelectionRange(root, originalAnchor);
    const range = original && (scope === 'original' ? original : module?.resizeSelectionRange(root, original, scope));
    if (!range) {
      showToast('无法确定此范围，请手动调整选区');
      return;
    }
    apply(scope, range);
  };
}
