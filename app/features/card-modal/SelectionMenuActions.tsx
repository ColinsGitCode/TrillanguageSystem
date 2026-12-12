import { ChevronDown, Highlighter, Palette, Sparkles } from 'lucide-react';
import type { Ref } from 'react';
import type { AnnotationColor } from '../../lib/cards/cards-api';
import type { CardType } from '../../lib/cards/types';
import { CARD_TYPE_LABEL, HIGHLIGHT_COLORS, SELECTION_CARD_TYPES } from './card-modal-model';
import { SelectionMenuButton } from './SelectionMenuButton';

type HighlightProps = {
  toolbarFirstActionRef: Ref<HTMLButtonElement>;
  annotationMode: string;
  isSavingAnnotation: boolean;
  annotationId: string | null;
  saveHighlight: (color: AnnotationColor) => Promise<void>;
  showToast: (message: string) => void;
};

export function SelectionHighlightAction({
  toolbarFirstActionRef, annotationMode, isSavingAnnotation, annotationId, saveHighlight, showToast,
}: HighlightProps) {
  return <SelectionMenuButton
    kind="color"
    ref={toolbarFirstActionRef}
    className="csa-highlight csa-command-tab"
    disabled={annotationMode !== 'annotations' || isSavingAnnotation}
    aria-label={annotationId ? '更改标记颜色' : '标记选区'}
    showToast={showToast}
    items={HIGHLIGHT_COLORS.map(({ label, value }) => ({
      label,
      icon: <span className={`csa-color-swatch is-${value}`} aria-hidden="true" />,
      run: () => void saveHighlight(value),
    }))}
  >
    {annotationId ? <Palette aria-hidden="true" /> : <Highlighter aria-hidden="true" />}
    {isSavingAnnotation ? '保存中…' : annotationId ? '改色' : '标记'}
    <ChevronDown aria-hidden="true" className="csa-caret" />
  </SelectionMenuButton>;
}

export function SelectionGenerateAction({ pending, showToast, onGenerate }: {
  pending: boolean;
  showToast: (message: string) => void;
  onGenerate: (type: CardType) => void;
}) {
  return <div className="csa-generate-wrap">
    <SelectionMenuButton
      kind="generate"
      className="csa-generate csa-command-tab"
      disabled={pending}
      showToast={showToast}
      items={SELECTION_CARD_TYPES.map(type => ({ label: CARD_TYPE_LABEL[type], run: () => onGenerate(type) }))}
    >
      <Sparkles aria-hidden="true" /> {pending ? '入队中…' : '生成卡片'}
      <ChevronDown aria-hidden="true" className="csa-caret" />
    </SelectionMenuButton>
  </div>;
}
