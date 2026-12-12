export type CardType = 'trilingual' | 'grammar_ja' | 'scenario_phrase';
export type SourceMode = 'input' | 'ocr' | 'selection' | null;

export type FolderFile = {
  file: string;
  title: string;
  cardType?: CardType;
  card_type?: CardType;
  generationId?: number;
  sourceFolder?: string;
  sourceBaseFilename?: string;
  resurfacedToday?: boolean;
};

export type DuplicateCardSummary = {
  generationId: number;
  phrase: string;
  cardType: CardType;
  contentHash: string | null;
  folderName: string;
  baseFilename: string;
  generationDate: string | null;
  createdAt: string | null;
};

export type CardEngagementStats = {
  generationId: number;
  phrase: string;
  cardType: CardType;
  generationRequests: number;
  duplicateHits: number;
  opens: number;
  addedToToday: number;
  newVersionRequests: number;
  successfulVersions: number;
  reviewCount: number;
  attentionScore: number;
  lastInteractionAtUtc: string | null;
  lastInteractionDay: string | null;
};

export type GenerationJobStatus = 'queued' | 'running' | 'success' | 'failed' | 'cancelled';

export type GenerationJob = {
  id: number;
  seq?: number;
  status: GenerationJobStatus;
  jobType: CardType;
  phraseRaw?: string;
  phraseNormalized: string;
  sourceMode?: SourceMode;
  targetFolder?: string;
  attempts?: number;
  maxRetries?: number;
  retryAfterTs?: number | null;
  errorMessage?: string | null;
  createdAt?: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  resultFolder?: string | null;
  resultBaseFilename?: string | null;
};

export type QueueSummary = {
  queued?: number;
  running?: number;
  success?: number;
  failed?: number;
  cancelled?: number;
  total?: number;
};

export type GenerationJobEvent = {
  id: number;
  jobId: number;
  eventType: string;
  payload?: Record<string, unknown> | string | null;
  createdAt?: string;
};

export type GenerationRecord = {
  id: number;
  phrase: string;
  card_type?: CardType;
  folder_name: string;
  base_filename: string;
  llm_provider?: string;
  llm_model?: string;
  generation_date?: string;
  markdown_content?: string;
  observability?: {
    quality_score?: number;
    quality_dimensions?: Record<string, number> | string;
    quality_warnings?: string[] | string;
    quality_checks?: Record<string, unknown> | string;
    tokens_input?: number;
    tokens_output?: number;
    tokens_total?: number;
    cost_total?: number;
    performance_total_ms?: number;
    performance_phases?: Record<string, number> | string;
    prompt_full?: string;
    prompt_parsed?: Record<string, unknown> | string;
    llm_output?: string;
    metadata?: Record<string, unknown>;
  };
};

export type HealthService = { name?: string; status?: string; message?: string; critical?: boolean };
export type HealthResponse = {
  status?: string;
  healthy?: boolean;
  services?: HealthService[] | Record<string, HealthService>;
  system?: {
    overallStatus?: string;
    criticalOnline?: boolean;
  };
};

export type LessonSentence = {
  ja: string; reading: string; zh: string; normal: string; slow: string;
  ruby?: (string | { base: string; reading: string })[]; en?: string; enAudio?: string;
};

export type LessonCardNeighbor = { id: string; title: string; slug?: string };

export type CardModalNavigation = {
  position: number;
  total: number;
  prevTitle: string | null;
  nextTitle: string | null;
  onPrev: (() => void) | null;
  onNext: (() => void) | null;
};

export type CardSelection = {
  folder: string;
  baseName: string;
  title: string;
  cardType: CardType;
  generationId?: number;
};

export type LessonSource = {
  title: string; lessonTitle: string; markdown: string; audio: Record<string, string>; digest: string;
  // Where the card sits in its lesson (or saved list), so the reader can page through it.
  slug?: string; lessonLabel?: string | null; position?: number; total?: number; speaker?: 'teacher' | 'parent' | null;
  prev?: LessonCardNeighbor | null; next?: LessonCardNeighbor | null;
  fromSaved?: boolean;
  // The card's own sentence, shown first; normal/slow are keys into `audio`.
  lead?: LessonSentence | null;
  related?: LessonSentence[];
  // Server-side "还想练" mark state when the mark store is available.
  mark?: { url: string; token: string } | null;
};

// Only the reader accepts a lesson. Generation, editing and file APIs still require a CardSelection.
export type ReaderSelection = CardSelection | {
  cardType: 'lesson';
  folder: string;
  baseName: string;
  title: string;
  lesson: LessonSource;
};
