// Only the fields the renderer reads; the textbook feature's TextbookTrack
// satisfies this shape, so this shared module never imports the feature.
export type TextbookRenderExpression = {
  expression_id: number;
  official_en_text: string;
  ja_ruby_html: string;
  zh_cue_text: string;
  lifecycle: 'active' | 'retired';
};

export type TextbookRenderTrack = {
  id: number;
  expressions: TextbookRenderExpression[];
};

export function escapeTextbookText(value: string): string;
export function buildTextbookTrackDocument(track: TextbookRenderTrack): string;
