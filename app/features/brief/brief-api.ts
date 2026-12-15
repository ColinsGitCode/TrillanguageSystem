import { requestJson } from '../../lib/api/client';
import type { BriefSummary, DailyBrief } from './types';

export const briefApi = {
  list: (limit = 60) => requestJson<{ success: true; briefs: BriefSummary[] }>(
    `/api/briefs?limit=${encodeURIComponent(String(limit))}`
  ),
  latest: () => requestJson<{
    success: true;
    brief: DailyBrief | null;
    availableDates: string[];
  }>('/api/briefs/latest'),
  byDate: (date: string) => requestJson<{ success: true; brief: DailyBrief }>(
    `/api/briefs/${encodeURIComponent(date)}`
  ),
};
