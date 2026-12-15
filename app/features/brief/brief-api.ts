import { requestJson } from '../../lib/api/client';
import type { BriefGlossaryLookup, BriefSummary, DailyBrief } from './types';

export const briefApi = {
  list: (limit = 60) => requestJson<{ success: true; briefs: BriefSummary[] }>(
    `/api/briefs?limit=${encodeURIComponent(String(limit))}`
  ),
  search: (query: string, limit = 20) => {
    const params = new URLSearchParams({ q: query.trim(), limit: String(limit) });
    return requestJson<{ success: true; query: string; briefs: BriefSummary[] }>(`/api/briefs?${params}`);
  },
  latest: () => requestJson<{
    success: true;
    brief: DailyBrief | null;
    existingPhrases?: string[];
    availableDates: string[];
  }>('/api/briefs/latest'),
  byDate: (date: string) => requestJson<{
    success: true;
    brief: DailyBrief;
    existingPhrases?: string[];
  }>(`/api/briefs/${encodeURIComponent(date)}`),
  lookupGlossary: (text: string, language: 'en' | 'ja', reading?: string) => {
    const params = new URLSearchParams({ text, language });
    if (reading) params.set('reading', reading);
    return requestJson<{ success: true; lookup: BriefGlossaryLookup }>(
      `/api/local-glossary/lookup?${params}`
    );
  },
};
