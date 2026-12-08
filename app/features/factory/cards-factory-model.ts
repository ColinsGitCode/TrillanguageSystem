import type { ShellActivityStatus } from '../../components/shell';
import type { CardType, FolderFile, GenerationJob } from '../../lib/cards/types';

// Pure helpers for the Cards Factory page: card-type labels, date archive
// grouping, the library's filter and sort, and queue/activity wording.

export type CardSort = 'newest' | 'title' | 'type';
export type CardDensity = 'comfortable' | 'compact';
export type LibraryMode = 'folders' | 'history';
export type DateGroupItem = { folder: string; day: string; title: string };

export function createInteractionKey(prefix: string) {
  return `${prefix}:${crypto.randomUUID()}`;
}

export const CARD_CONFIG: Record<CardType, { label: string }> = {
  trilingual: { label: '三语卡' },
  grammar_ja: { label: '语法卡' },
  scenario_phrase: { label: '场景卡' },
};

export function cardTypeOf(file: FolderFile): CardType {
  const value = file.cardType || file.card_type || 'trilingual';
  return value in CARD_CONFIG ? value : 'trilingual';
}

export function dateParts(folder: string) {
  const match = folder.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!match) return { group: '其它', day: folder, title: folder };
  const day = Number(match[3]);
  return { group: `${match[1]}.${match[2]}`, day: `${day} 日`, title: `${match[1]}.${match[2]}.${match[3]}` };
}

export function queueCounts(jobs: GenerationJob[]) {
  return jobs.reduce((result, job) => {
    result[job.status] = (result[job.status] || 0) + 1;
    return result;
  }, {} as Record<string, number>);
}

export function shellStatusForJob(status: GenerationJob['status']): ShellActivityStatus {
  if (status === 'success') return 'succeeded';
  return status;
}

export function jobActivitySummary(job: GenerationJob) {
  if (job.status === 'queued') return `任务 #${job.id} 正在等待生成`;
  if (job.status === 'running') return `任务 #${job.id} 正在生成`;
  if (job.status === 'success') return `任务 #${job.id} 已生成学习卡`;
  if (job.status === 'failed') return `任务 #${job.id} 生成失败`;
  return `任务 #${job.id} 已取消`;
}

// Date folders grouped by month (YYYY.MM), newest month first.
export function groupFoldersByMonth(folders: string[]) {
  const groups = new Map<string, DateGroupItem[]>();
  for (const folder of folders) {
    const parts = dateParts(folder);
    const items = groups.get(parts.group) || [];
    items.push({ folder, day: parts.day, title: parts.title });
    groups.set(parts.group, items);
  }
  return Array.from(groups.entries()).sort(([a], [b]) => b.localeCompare(a));
}

// The selected date's cards that match the search text, in the chosen order.
export function filterAndSortFiles(files: FolderFile[], search: string, sort: CardSort) {
  const query = search.trim().toLocaleLowerCase();
  const collator = new Intl.Collator(['zh-CN', 'ja', 'en'], { sensitivity: 'base', numeric: true });
  const result = files
    .map((file, index) => ({ file, index, type: cardTypeOf(file) }))
    .filter(({ file, type }) => !query || [
      file.title,
      file.file,
      CARD_CONFIG[type].label,
    ].some((value) => String(value || '').toLocaleLowerCase().includes(query)));
  if (sort === 'title') {
    result.sort((left, right) => collator.compare(left.file.title || left.file.file, right.file.title || right.file.file));
  } else if (sort === 'type') {
    result.sort((left, right) => (
      collator.compare(CARD_CONFIG[left.type].label, CARD_CONFIG[right.type].label)
      || collator.compare(left.file.title || left.file.file, right.file.title || right.file.file)
    ));
  } else {
    result.sort((left, right) => left.index - right.index);
  }
  return result;
}
