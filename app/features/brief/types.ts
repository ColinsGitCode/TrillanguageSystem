export type BriefRubyPart = string | { base: string; reading: string };

export type BriefSource = {
  outlet: string;
  label: string;
  url: string;
};

export type BriefNhkQuote = {
  ja: string;
  reading: string;
  zh: string;
  ruby?: BriefRubyPart[];
};

export type BriefStory = {
  id: string;
  category: string;
  headlineZh: string;
  headlineEn: string;
  summaryZh: string;
  summaryEn: string;
  bbcAngle?: string;
  nhkQuote: BriefNhkQuote;
  sources: BriefSource[];
};

export type BriefBbcDigest = {
  title: string;
  publishedAt: string;
  summaryZh: string;
  summaryEn: string;
  url: string;
};

export type BriefVocabulary = {
  ja: string;
  reading: string;
  en: string;
  zh: string;
  context: string;
};

export type BriefWatchNext = {
  zh: string;
  en: string;
};

export type DailyBrief = {
  format: 'daily-brief/v1';
  date: string;
  timeZone: string;
  generatedAtUtc: string;
  title: string;
  overview: {
    zh: string;
    en: string;
  };
  items: BriefStory[];
  bbcDigest: BriefBbcDigest[];
  vocabulary: BriefVocabulary[];
  watchNext: BriefWatchNext[];
};

export type BriefSummary = {
  date: string;
  title: string;
  overviewZh: string;
  overviewEn: string;
  itemCount: number;
  vocabCount: number;
  generatedAtUtc: string;
};

export type BriefDisplayMode = 'bilingual' | 'zh' | 'en';
