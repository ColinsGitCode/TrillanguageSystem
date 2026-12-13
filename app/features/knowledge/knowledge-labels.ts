import { ApiError } from '../../lib/api/client';
import type { StudyItem } from '../learning/types';
import type {
  KnowledgeKind,
  KnowledgeLanguage,
  RecentKnowledgeLookup,
} from './types';

export const languageLabels: Record<KnowledgeLanguage, string> = {
  en: 'English',
  ja: '日本語',
  zh: '中文',
};

export const kindLabels: Record<KnowledgeKind, string> = {
  lexeme: '词语',
  phrase: '短语',
  grammar_pattern: '语法',
};

export const formKindLabels = {
  canonical: '规范写法',
  'inflection-of': '活用形式',
  'polite-of': '礼貌表达',
} as const;

export const evidenceSourceLabels = {
  generation: '学习卡',
  study_item: '复习内容',
  textbook_expression: '教材表达',
} as const;

export const studyUnitLabels: Record<string, string> = {
  trilingual_en: '三语卡 · 英语',
  trilingual_ja: '三语卡 · 日语',
  grammar_ja: '语法卡',
  scenario_bilingual: '场景卡 · 英日',
  textbook_en: '教材课程 · 英语',
  textbook_ja: '教材课程 · 日语',
  whole_card: '完整卡片',
};

export const resolutionFilters = [
  { id: 'all' as const, label: '全部' },
  { id: 'pending' as const, label: '待确认' },
];

export function resolutionCaseLabel(caseKind: string) {
  if (caseKind === 'ambiguous-surface') return '同一写法可能对应多个词义';
  if (caseKind === 'no-safe-candidate') return '没有足够可靠的候选';
  if (caseKind === 'identity-conflict') return '知识点身份存在冲突';
  return '需要人工确认';
}

export function candidateSourceLabel(source?: string, reason?: string) {
  if (source === 'llm-proposal') return 'AI 候选 · 尚未确认';
  if (source === 'user') return '人工提供的候选';
  return reason || '规则分析得到的候选';
}

export function apiCode(error: unknown) {
  if (!(error instanceof ApiError) || !error.payload || typeof error.payload !== 'object') return '';
  return 'code' in error.payload ? String((error.payload as { code?: unknown }).code || '') : '';
}

export function itemStatus(item: StudyItem, queued: boolean, intentStatus?: string) {
  if (intentStatus === 'completed') return '今日已学习';
  if (queued || intentStatus === 'active') return '已在今日队列';
  if (!item.scheduleState) return '尚未开始学习';
  return '可加入本次学习';
}

export function recentLookupStatus(lookup: RecentKnowledgeLookup) {
  if (lookup.point || lookup.resolutionCase?.resolvedPointId) return '已归属';
  if (lookup.resolutionCase?.status === 'open') return '待确认';
  if (lookup.resolutionCase?.status === 'dismissed') return '已忽略';
  return '未解决';
}

export function formatLookupTime(value: string) {
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'Asia/Tokyo',
  }).format(new Date(value));
}
