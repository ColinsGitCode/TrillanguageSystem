import { ApiError } from '../../lib/api/client';
import type { AnnotationColor } from '../../lib/cards/cards-api';
import type { CardType } from '../../lib/cards/types';

// Labels and messages shared by the card reader and its selection toolbar.

export const CARD_TYPE_LABEL: Record<CardType, string> = {
  trilingual: '三语卡',
  grammar_ja: '语法卡',
  scenario_phrase: '场景卡',
};
export const SELECTION_CARD_TYPES: CardType[] = ['trilingual', 'grammar_ja', 'scenario_phrase'];

export const HIGHLIGHT_COLORS: Array<{
  value: AnnotationColor;
  label: string;
}> = [
  { value: 'red', label: '红色重点' },
  { value: 'yellow', label: '黄色提示' },
  { value: 'green', label: '绿色掌握' },
  { value: 'blue', label: '蓝色补充' },
];
export const COLOR_LABEL = Object.fromEntries(
  HIGHLIGHT_COLORS.map((item) => [item.value, item.label])
) as Record<AnnotationColor, string>;

export function lookupErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return '知识点查询失败，请重试。';
  const payload = error.payload as { code?: string } | null;
  if (error.status === 404 || payload?.code === 'KG_FEATURE_DISABLED') {
    return '知识点功能当前未启用。';
  }
  if (error.status === 400) {
    return '选区内容与所选语言不匹配，请重新确认语言或知识类型。';
  }
  if (error.status === 409) return '这次查询与已有记录冲突，请重新发起。';
  return '知识点查询失败，请重试。';
}
