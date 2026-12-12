import createDOMPurify from 'dompurify';
import { marked } from 'marked';
import type { ReaderSelection } from './types';
import { extractCardTitle } from './card-title.mjs';
import { decorateCardRoot } from './card-layout.mjs';
import {
  adaptAudioToButtons,
  CARD_RENDER_ALLOWED_ATTR,
  CARD_RENDER_ALLOWED_TAGS,
  normalizeLoanwordAnnotations,
} from './card-render-transforms.mjs';

function purify(html: string) {
  if (typeof window === 'undefined') {
    return '<div class="safe-render-error" role="alert">卡片内容暂时无法安全显示。</div>';
  }
  const DOMPurify = createDOMPurify(window);
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    ADD_TAGS: CARD_RENDER_ALLOWED_TAGS,
    ADD_ATTR: CARD_RENDER_ALLOWED_ATTR,
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed'],
    FORBID_ATTR: ['style'],
  });
}

export function renderCardMarkdown(
  markdown: string,
  cardType: ReaderSelection['cardType'],
  folder: string,
  options: { readingLayout?: boolean } = {},
) {
  const parsed = String(marked.parse(normalizeLoanwordAnnotations(markdown || '')));
  const withAudioButtons = adaptAudioToButtons(parsed, folder);
  const safe = purify(withAudioButtons);
  const html = `<div class="react-card-renderer card-type-${cardType}" data-card-renderer-version="2" data-card-type="${cardType}">${safe}</div>`;
  if (!options.readingLayout || typeof document === 'undefined') return html;
  // Runs after sanitizing and only adds attributes and wrappers, so the card's
  // visible text, which highlights are anchored to, is unchanged.
  const template = document.createElement('template');
  template.innerHTML = html;
  const root = template.content.firstElementChild;
  if (root instanceof HTMLElement) decorateCardRoot(root, cardType);
  return template.innerHTML;
}

export function extractMarkdownTitle(markdown: string, fallback: string) {
  return extractCardTitle(markdown, fallback);
}
