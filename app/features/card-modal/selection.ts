import { buildVisibleTextProjection, normalizeProjectionText } from '../../lib/annotations/text-projection.mjs';
import { resolveAnchor } from '../../lib/annotations/annotation-anchor.mjs';
import type { CardAnnotationSelector } from '../../lib/annotations/annotation-render.mjs';
import type { PronunciationToken } from '../../lib/pronunciation/pronunciation-overlay';
import type { CardLookupLanguage } from './selection-actions';

export type SelectionScope = 'original' | 'word' | 'phrase' | 'sentence';

// Each capture is a separate occurrence, even if the phrase and offsets repeat.
export type CardTextSelection = {
  occurrence: number;
  root: HTMLElement;
  phrase: string;
  contextText: string;
  language: CardLookupLanguage | null;
  pronunciationToken: PronunciationToken | null;
  annotationId: string | null;
  range: Range | null;
  anchor: CardAnnotationSelector | null;
  originalAnchor: CardAnnotationSelector | null;
  scope: SelectionScope;
  focusToolbar: boolean;
};

// Unlike a stored annotation, a live selection must not follow a lone matching word.
export function restoreSelectionRange(root: HTMLElement, anchor: CardAnnotationSelector | null) {
  return anchor ? resolveAnchor(root, anchor, { allowQuoteOnly: false }).range : null;
}

export function setBrowserRange(range: Range) {
  const selection = range.startContainer.ownerDocument?.getSelection();
  if (!selection) return false;
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
}

export function annotationBounds(container: HTMLElement, annotationId: string) {
  const rects = Array.from(container.querySelectorAll<HTMLElement>('[data-annotation-id]'))
    .filter(node => node.dataset.annotationId === annotationId)
    .map(node => node.getBoundingClientRect()).filter(rect => rect.width > 0);
  if (!rects.length) return null;
  const left = Math.min(...rects.map(rect => rect.left));
  const top = Math.min(...rects.map(rect => rect.top));
  return new DOMRect(left, top,
    Math.max(...rects.map(rect => rect.right)) - left,
    Math.max(...rects.map(rect => rect.bottom)) - top);
}

// Ruby-aware 选区文本提取使用与整卡注解锚定相同的可见基文投影。这样选区生成与
// 后续 annotation selector 对 ruby、音频和外来语标签保持同一文本口径。

export function normalizeSelectionPhrase(text: string): string {
  let cleaned = normalizeProjectionText(String(text || ''));
  cleaned = cleaned
    .replace(/^[-•\s]+/, '')
    .replace(/^例句\s*\d+\s*[：:]\s*/i, '')
    .replace(/^[“"'\s]+|[”"'\s]+$/g, '');
  return cleaned.trim();
}

function extractRubyBaseText(rubyEl: Element): string {
  return normalizeSelectionPhrase(buildVisibleTextProjection(rubyEl).rawText);
}

export type SelectionCandidate = {
  rawText: string;
  normalized: string;
  contextText: string;
  range: Range;
};

function caretRangeFromPoint(document: Document, clientX: number, clientY: number): Range | null {
  const pointDocument = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const position = pointDocument.caretPositionFromPoint?.(clientX, clientY);
  if (position) {
    const range = document.createRange();
    range.setStart(position.offsetNode, position.offset);
    range.collapse(true);
    return range;
  }
  return pointDocument.caretRangeFromPoint?.(clientX, clientY) || null;
}

function isWordCharacter(value: string): boolean {
  return /[\p{L}\p{N}'’_-]/u.test(value);
}

function selectionSemanticBlock(container: HTMLElement, node: Node): Element {
  const element = node.nodeType === Node.ELEMENT_NODE
    ? (node as Element)
    : node.parentElement;
  return element?.closest('li, p, h1, h2, h3, h4, blockquote, td, th, dt, dd') || container;
}

export function selectionRangeContainsPoint(range: Range, clientX: number, clientY: number): boolean {
  const document = range.startContainer.ownerDocument;
  if (!document) return false;
  const point = caretRangeFromPoint(document, clientX, clientY);
  if (!point) return false;
  try {
    return range.comparePoint(point.startContainer, point.startOffset) === 0;
  } catch {
    return false;
  }
}

export function buildWordRangeAtPoint(
  container: HTMLElement,
  clientX: number,
  clientY: number
): Range | null {
  const caret = caretRangeFromPoint(container.ownerDocument, clientX, clientY);
  if (!caret || !container.contains(caret.startContainer)) return null;
  const node = caret.startContainer;
  if (node.nodeType !== Node.TEXT_NODE) return null;
  const value = node.nodeValue || '';
  if (!value) return null;

  let index = Math.min(caret.startOffset, value.length - 1);
  if (!isWordCharacter(value[index] || '') && index > 0 && isWordCharacter(value[index - 1])) index -= 1;
  if (!isWordCharacter(value[index] || '')) return null;

  let start = index;
  let end = index + 1;
  while (start > 0 && isWordCharacter(value[start - 1])) start -= 1;
  while (end < value.length && isWordCharacter(value[end])) end += 1;
  const range = container.ownerDocument.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  return range;
}

// A "label: value" item keeps its ": " in the DOM but hides it (card-layout.mjs).
// A selection that starts at the end of the label, or inside the hidden
// separator, begins at the value as far as the reader can see, so move it
// there; otherwise the phrase comes out as ": 昨夜". A selection that really
// includes the label keeps the separator.
function trimHiddenFieldSeparators(range: Range, container: HTMLElement) {
  const document = container.ownerDocument;
  for (const separator of Array.from(container.querySelectorAll('.card-field-sep'))) {
    if (!range.intersectsNode(separator)) continue;
    const before = document.createRange();
    before.setStart(range.startContainer, range.startOffset);
    before.setEndBefore(separator);
    if (!before.toString().trim()) range.setStartAfter(separator);
    const after = document.createRange();
    after.setStartAfter(separator);
    after.setEnd(range.endContainer, range.endOffset);
    if (!after.toString().trim()) range.setEndBefore(separator);
  }
}

export function buildSelectionCandidate(container: HTMLElement, proposed?: Range): SelectionCandidate | null {
  const sel = container.ownerDocument.getSelection();
  const source = proposed ?? (sel?.rangeCount ? sel.getRangeAt(0) : null);
  if (!source) return null;
  const range = source.cloneRange();
  if (range.collapsed) return null;
  if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) return null;
  trimHiddenFieldSeparators(range, container);
  if (range.collapsed) return null;

  // 选区动作面向一个词、短语或句子。拒绝跨标题、段落和列表项的大范围误选，
  // 否则一次右键可能沿用浏览器中残留的整页选区。
  if (
    selectionSemanticBlock(container, range.startContainer)
    !== selectionSemanticBlock(container, range.endContainer)
  ) return null;

  const fragment = range.cloneContents();
  const rawText = buildVisibleTextProjection(fragment).rawText.trim();
  let normalized = normalizeSelectionPhrase(rawText);

  // 用户可能只选中了 rt 注音，尝试回退到 ruby 主体文本。
  if (!normalized) {
    const anchorEl = range.startContainer.nodeType === Node.ELEMENT_NODE
      ? (range.startContainer as Element)
      : range.startContainer.parentElement;
    const rubyEl = anchorEl?.closest?.('ruby');
    if (rubyEl && container.contains(rubyEl)) {
      normalized = extractRubyBaseText(rubyEl);
    }
  }

  if (!normalized) return null;
  if (Array.from(normalized).length > 200) return null;
  const semanticBlock = selectionSemanticBlock(container, range.startContainer);
  const contextText = Array.from(buildVisibleTextProjection(semanticBlock).text)
    .slice(0, 400)
    .join('');
  return { rawText, normalized, contextText, range };
}
