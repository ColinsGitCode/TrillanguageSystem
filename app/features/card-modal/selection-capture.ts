import { createAnchor } from '../../lib/annotations/annotation-anchor.mjs';
import {
  pronunciationTokenForRange,
  rangeIntersectsPronunciationToken,
} from '../../lib/pronunciation/pronunciation-overlay';
import { inferLookupLanguage } from './selection-actions';
import { buildSelectionCandidate, type CardTextSelection, type SelectionScope } from './selection';

export type SelectionCapture = Omit<CardTextSelection, 'occurrence'>;
export type SelectionResize = { scope: SelectionScope; range: Range; originalAnchor: CardTextSelection['originalAnchor'] };
type CaptureResult =
  | { kind: 'annotation'; id: string }
  | { kind: 'multiple' }
  | { kind: 'text'; selection: SelectionCapture };

// Read the DOM without changing the toolbar, draft, or browser selection.
export function readCardSelection(
  root: HTMLElement,
  focusToolbar: boolean,
  ignoreAnnotations: boolean,
  resize?: SelectionResize,
): CaptureResult | null {
  const candidate = buildSelectionCandidate(root, resize?.range);
  if (!candidate) return null;
  const { range, normalized: phrase, contextText } = candidate;
  if (!ignoreAnnotations) {
    let id: string | undefined;
    for (const node of root.querySelectorAll<HTMLElement>('[data-annotation-id]')) {
      const current = node.dataset.annotationId;
      if (!current || !range.intersectsNode(node)) continue;
      if (id && id !== current) return { kind: 'multiple' };
      id = current;
    }
    if (id) return { kind: 'annotation', id };
  }

  let anchor: CardTextSelection['anchor'] = null;
  try {
    anchor = createAnchor(root, range);
  } catch {
    // Copy and read-aloud still work when the text cannot be anchored.
  }
  return {
    kind: 'text',
    selection: {
      root, phrase, contextText, focusToolbar,
      language: rangeIntersectsPronunciationToken(root, range) ? 'ja' : inferLookupLanguage(phrase),
      pronunciationToken: pronunciationTokenForRange(root, range),
      annotationId: null, range: range.cloneRange(), anchor,
      originalAnchor: resize ? resize.originalAnchor : anchor,
      scope: resize?.scope ?? 'original',
    },
  };
}
