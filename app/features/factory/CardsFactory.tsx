import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ProductShell } from '../../components/ProductShell';
import {
  publishShellActivity,
  publishShellFeedback,
  readStoredActivities,
} from '../../components/shell';
import { ApiError } from '../../lib/api/client';
import { DeferredCardModal } from '../card-modal/DeferredCardModal';
import { cardsApi } from '../../lib/cards/cards-api';
import { rememberSubmittedJob } from '../../lib/cards/queue-cache';
import type { ComposerSubmitResult } from './QuickComposer';
import { CardLibrary } from './CardLibrary';
import { DateRail } from './DateRail';
import {
  CARD_CONFIG,
  cardTypeOf,
  createInteractionKey,
  jobActivitySummary,
  queueCounts,
  shellStatusForJob,
  type LibraryMode,
} from './cards-factory-model';
import type { CardModalNavigation, CardSelection, CardType, DuplicateCardSummary, FolderFile, GenerationJob, SourceMode } from '../../lib/cards/types';

const QuickComposer = lazy(() => import('./QuickComposer').then(module => ({ default: module.QuickComposer })));
const QueuePanel = lazy(() => import('./QueuePanel').then(module => ({ default: module.QueuePanel })));
const PracticeEntry = lazy(() => import('../practice/PracticeEntry').then(module => ({ default: module.PracticeEntry })));

function useHydrated() {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return hydrated;
}

export function CardsFactory() {
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const [cardType, setCardType] = useState<CardType>('trilingual');
  const [selectedFolder, setDefaultFolder] = useState('');
  // Set once the selected date stops following the newest one: when a date is
  // chosen (a date click, a card or job opened, cards sent to today) or when
  // the default has been picked from both date sources.
  const folderSettledRef = useRef(false);
  const setSelectedFolder = useCallback((folder: string) => {
    folderSettledRef.current = true;
    setDefaultFolder(folder);
  }, []);
  const [selectedCard, setSelectedCard] = useState<CardSelection | null>(null);
  const [cardSequence, setCardSequence] = useState<CardSelection[]>([]);
  const [queueOpen, setQueueOpen] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const composerTriggerRef = useRef<HTMLButtonElement>(null);
  const [submitting, setSubmitting] = useState(false);
  // Jobs handed over from the composer since the page loaded, newest first. The
  // registry keeps the job as the server first returned it, so the tray can
  // show it before the next queue poll includes it.
  const [sessionJobIds, setSessionJobIds] = useState<number[]>([]);
  const sessionRegistryRef = useRef<Map<number, GenerationJob>>(new Map());
  const [selectedQueueJobId, setSelectedQueueJobId] = useState<number | null>(null);
  const [libraryMode, setLibraryMode] = useState<LibraryMode>('folders');
  const [notice, setNotice] = useState('');
  const lastSuccessRef = useRef(0);
  const trackedJobIdsRef = useRef<Set<number>>(new Set());
  const publishedJobStatusRef = useRef<Map<number, GenerationJob['status']>>(new Map());

  const healthQuery = useQuery({
    queryKey: ['health'], queryFn: cardsApi.health, enabled: hydrated, refetchInterval: 15_000,
  });
  const foldersQuery = useQuery({
    queryKey: ['folders'], queryFn: cardsApi.folders, enabled: hydrated, refetchInterval: 60_000,
  });
  const todayCardsQuery = useQuery({
    queryKey: ['card-engagement', 'today'], queryFn: cardsApi.todayCards, enabled: hydrated,
  });
  const filesQuery = useQuery({
    queryKey: ['files', selectedFolder],
    queryFn: () => cardsApi.files(selectedFolder),
    enabled: hydrated && Boolean(selectedFolder),
  });
  const summaryQuery = useQuery({
    queryKey: ['queue', 'summary'], queryFn: cardsApi.queueSummary, enabled: hydrated,
    refetchOnWindowFocus: 'always',
    refetchInterval: ({ state }) => queueOpen || state.data?.summary.running || state.data?.summary.queued ? 1500 : 30_000,
  });
  const summaryActive = Boolean(summaryQuery.data?.summary.running || summaryQuery.data?.summary.queued);
  const jobsQuery = useQuery({
    queryKey: ['queue', 'jobs'], queryFn: cardsApi.jobs,
    enabled: (query) => hydrated && (queueOpen || summaryActive || summaryQuery.isError
      || Boolean(query.state.data?.jobs.some(job => job.status === 'running' || job.status === 'queued'))),
    refetchInterval: 1500,
    refetchOnWindowFocus: 'always',
  });

  const lastSummarySuccess = useRef<number | undefined>(undefined);
  useEffect(() => {
    const success = summaryQuery.data?.summary.success;
    if (success === undefined) return;
    if (lastSummarySuccess.current !== undefined && success !== lastSummarySuccess.current) {
      for (const key of ['folders', 'files', 'history', 'card-engagement']) void queryClient.invalidateQueries({ queryKey: [key] });
    }
    lastSummarySuccess.current = success;
  }, [summaryQuery.data?.summary.success, queryClient]);
  const physicalFolders = useMemo(() => foldersQuery.data?.folders || [], [foldersQuery.data]);
  const todayFolder = todayCardsQuery.data?.learningDay?.replaceAll('-', '') || '';
  const folders = useMemo(() => {
    const result = new Set(physicalFolders);
    if (todayFolder && (todayCardsQuery.data?.cards.length || sessionJobIds.length)) result.add(todayFolder);
    return [...result];
  }, [physicalFolders, todayCardsQuery.data?.cards.length, todayFolder, sessionJobIds.length]);
  const files = useMemo(() => {
    const physical = filesQuery.data?.files || [];
    if (!todayFolder || selectedFolder !== todayFolder) return physical;
    const merged = new Map(physical.map((file) => [`${selectedFolder}/${file.file}`, file]));
    for (const card of todayCardsQuery.data?.cards || []) {
      const key = `${card.folder}/${card.baseFilename}.html`;
      if (merged.has(key)) continue;
      merged.set(key, {
        file: `${card.baseFilename}.html`,
        title: card.phrase,
        cardType: card.cardType,
        generationId: card.id,
        sourceFolder: card.folder,
        sourceBaseFilename: card.baseFilename,
        resurfacedToday: true,
      });
    }
    return [...merged.values()];
  }, [filesQuery.data?.files, selectedFolder, todayCardsQuery.data?.cards, todayFolder]);
  const jobs = useMemo(() => jobsQuery.data?.jobs || [], [jobsQuery.data]);
  const computedCounts = queueCounts(jobs);
  const summary = summaryQuery.data?.summary || computedCounts;
  const activeJob = jobs.find((job) => job.status === 'running') || jobs.find((job) => job.status === 'queued') || null;
  const queueUnavailable = (jobsQuery.isError && !jobsQuery.data) || (summaryQuery.isError && !summaryQuery.data);
  const queueRefreshFailed = (jobsQuery.isError && Boolean(jobsQuery.data))
    || (summaryQuery.isError && Boolean(summaryQuery.data));
  const queueInitialLoading = (jobsQuery.isLoading || summaryQuery.isLoading)
    && !jobsQuery.data
    && !summaryQuery.data;
  const queueRefreshing = (jobsQuery.isFetching || summaryQuery.isFetching)
    && Boolean(jobsQuery.data || summaryQuery.data)
    && !queueRefreshFailed;
  const queueStatusLabel = queueUnavailable
    ? '暂不可读'
    : queueRefreshFailed
      ? '刷新失败'
      : queueInitialLoading
        ? '读取中'
        : (summary.running || activeJob?.status === 'running')
          ? '生成中'
          : (summary.queued || activeJob?.status === 'queued') ? '排队中' : '空闲';
  const queueStatusDescription = queueUnavailable
    ? '点击查看详情并重新读取'
    : queueRefreshFailed
      ? '正在显示上次成功读取的队列'
      : queueInitialLoading
        ? '正在读取任务状态'
        : activeJob?.phraseNormalized || (summaryActive ? '正在读取任务详情' : '当前没有生成任务');

  // The library opens on the newest date. The archive and today's resurfaced
  // cards answer separately, so a default taken from the first answer moves to
  // a newer date the second one adds. After that the date stays put, as the
  // reader may already be browsing it, until it leaves the list.
  const dateSourcesSettled = foldersQuery.status !== 'pending' && todayCardsQuery.status !== 'pending';
  useEffect(() => {
    if (!folders.length) return;
    const keep = Boolean(selectedFolder) && folders.includes(selectedFolder) && folderSettledRef.current;
    if (!keep) {
      const newest = [...folders].sort().reverse()[0];
      if (selectedFolder !== newest) setDefaultFolder(newest);
    }
    if (dateSourcesSettled) folderSettledRef.current = true;
  }, [dateSourcesSettled, folders, selectedFolder]);

  useEffect(() => {
    if (!hydrated) return;
    try {
      const saved = localStorage.getItem('three-lans:composer-card-type');
      if (saved && saved in CARD_CONFIG) setCardType(saved as CardType);
    } catch {
      // Storage can be unavailable; the composer then starts from 三语卡.
    }
  }, [hydrated]);

  const changeCardType = (type: CardType) => {
    setCardType(type);
    try {
      localStorage.setItem('three-lans:composer-card-type', type);
    } catch {
      // The choice still holds for this visit.
    }
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      // A card or the queue dialog owns the keyboard while it is open.
      if (event.key.toLowerCase() !== 'k' || selectedCard || queueOpen) return;
      event.preventDefault();
      if (composerOpen) document.getElementById('qc-input')?.focus();
      else setComposerOpen(true);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [selectedCard, queueOpen, composerOpen]);

  useEffect(() => {
    const latestSuccess = Math.max(0, ...jobs.filter((job) => job.status === 'success').map((job) => job.id));
    if (latestSuccess > lastSuccessRef.current) {
      lastSuccessRef.current = latestSuccess;
      void queryClient.invalidateQueries({ queryKey: ['folders'] });
      void queryClient.invalidateQueries({ queryKey: ['files'] });
      void queryClient.invalidateQueries({ queryKey: ['history'] });
    }
  }, [jobs, queryClient]);

  useEffect(() => {
    if (!hydrated) return;
    for (const item of readStoredActivities()) {
      if (item.kind !== 'generation-job') continue;
      const id = Number(item.id);
      if (Number.isInteger(id)) trackedJobIdsRef.current.add(id);
    }

    const syncFromUrl = () => {
      const params = new URLSearchParams(window.location.search);
      const requestedId = Number(params.get('job'));
      setQueueOpen(params.get('queue') === '1');
      setSelectedQueueJobId(Number.isInteger(requestedId) && requestedId > 0 ? requestedId : null);
    };
    syncFromUrl();
    window.addEventListener('popstate', syncFromUrl);
    return () => window.removeEventListener('popstate', syncFromUrl);
  }, [hydrated]);

  useEffect(() => {
    for (const job of jobs) {
      const shouldTrack = trackedJobIdsRef.current.has(job.id)
        || job.status === 'queued'
        || job.status === 'running';
      if (!shouldTrack) continue;
      trackedJobIdsRef.current.add(job.id);
      const previousStatus = publishedJobStatusRef.current.get(job.id);
      if (previousStatus === job.status) continue;
      publishedJobStatusRef.current.set(job.id, job.status);
      publishShellActivity({
        id: String(job.id),
        kind: 'generation-job',
        status: shellStatusForJob(job.status),
        title: `${CARD_CONFIG[job.jobType]?.label || '学习卡'}生成`,
        summary: jobActivitySummary(job),
        href: `/?queue=1&job=${job.id}`,
      });
      if (previousStatus && job.status === 'success') {
        publishShellFeedback({
          id: `generation-success-${job.id}`,
          tone: 'success',
          message: `任务 #${job.id} 已生成完成`,
          actionLabel: '查看队列',
          actionHref: `/?queue=1&job=${job.id}`,
        });
      } else if (previousStatus && job.status === 'failed') {
        publishShellFeedback({
          id: `generation-failed-${job.id}`,
          tone: 'error',
          message: `任务 #${job.id} 生成失败`,
          actionLabel: '查看并重试',
          actionHref: `/?queue=1&job=${job.id}`,
        });
      }
    }
  }, [jobs]);

  const setQueueRoute = (open: boolean, jobId?: number | null) => {
    setQueueOpen(open);
    setSelectedQueueJobId(jobId || null);
    const url = new URL(window.location.href);
    if (open) {
      url.searchParams.set('queue', '1');
      if (jobId) url.searchParams.set('job', String(jobId));
      else url.searchParams.delete('job');
    } else {
      url.searchParams.delete('queue');
      url.searchParams.delete('job');
    }
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  };

  const registerSubmittedJob = (job: GenerationJob) => {
    rememberSubmittedJob(queryClient, job);
    trackedJobIdsRef.current.add(job.id);
    publishedJobStatusRef.current.set(job.id, job.status);
    publishShellActivity({
      id: String(job.id),
      kind: 'generation-job',
      status: shellStatusForJob(job.status),
      title: `${CARD_CONFIG[job.jobType]?.label || '学习卡'}生成`,
      summary: jobActivitySummary(job),
      href: `/?queue=1&job=${job.id}`,
    });
    sessionRegistryRef.current.set(job.id, job);
    setSessionJobIds((ids) => [job.id, ...ids.filter((id) => id !== job.id)].slice(0, 12));
  };

  const announceCreated = (created: GenerationJob[]) => {
    if (created.length === 1) {
      publishShellFeedback({
        id: `generation-created-${created[0].id}`,
        tone: 'success',
        message: `生成任务 #${created[0].id} 已加入队列`,
        actionLabel: '查看队列',
        actionHref: `/?queue=1&job=${created[0].id}`,
      });
    } else if (created.length > 1) {
      publishShellFeedback({
        id: `generation-created-batch-${created[0].id}`,
        tone: 'success',
        message: `${created.length} 个生成任务已加入队列`,
        actionLabel: '查看队列',
        actionHref: '/?queue=1',
      });
    }
  };

  // New cards land in today's folder, so the library follows them there and
  // their placeholders are visible while they generate.
  const followNewCards = async () => {
    if (libraryMode === 'folders' && todayFolder) setSelectedFolder(todayFolder);
    await queryClient.invalidateQueries({ queryKey: ['queue'] });
  };

  const submitLines = async (lines: string[], sourceMode: SourceMode): Promise<ComposerSubmitResult> => {
    setSubmitting(true);
    setNotice('');
    const created: GenerationJob[] = [];
    const skipped: string[] = [];
    const remaining: string[] = [];
    let failure = '';
    try {
      // One at a time, so the queue keeps the order the user typed.
      for (const value of lines) {
        try {
          // Preflight is still the authority: the composer's inline check is
          // read-only advice, and a card created in between is caught here.
          const interactionKey = createInteractionKey('generation');
          const preflight = await cardsApi.preflight({ phrase: value, cardType, interactionKey });
          if (preflight.duplicates.length || preflight.activeJob) {
            skipped.push(value);
            continue;
          }
          const { job } = await cardsApi.enqueue({
            phrase: value,
            cardType,
            sourceMode,
            duplicatePolicy: 'reject',
            interactionKey,
            preflightRecorded: true,
          });
          registerSubmittedJob(job);
          created.push(job);
        } catch (error) {
          if (error instanceof ApiError && error.status === 409) {
            skipped.push(value);
            continue;
          }
          remaining.push(value);
          failure ||= error instanceof Error ? error.message : String(error);
        }
      }
    } finally {
      setSubmitting(false);
    }
    announceCreated(created);
    if (failure) {
      setNotice(`有 ${remaining.length} 条没能加入队列：${failure}。它们还留在输入框里，可以再试一次。`);
    } else if (skipped.length) {
      setNotice(`${skipped.length} 条已经有卡片或正在生成，已跳过：${skipped.slice(0, 3).join('、')}${skipped.length > 3 ? ' 等' : ''}`);
    }
    if (created.length) await followNewCards();
    void queryClient.invalidateQueries({ queryKey: ['composer-duplicates'] });
    return { submitted: created.length, remaining };
  };

  const createVersion = async (value: string, sourceMode: SourceMode): Promise<ComposerSubmitResult> => {
    setSubmitting(true);
    setNotice('');
    try {
      const { job } = await cardsApi.enqueue({
        phrase: value,
        cardType,
        sourceMode,
        duplicatePolicy: 'create-version',
        interactionKey: createInteractionKey('new-version'),
      });
      registerSubmittedJob(job);
      announceCreated([job]);
      await followNewCards();
      void queryClient.invalidateQueries({ queryKey: ['composer-duplicates'] });
      return { submitted: 1, remaining: [] };
    } catch (error) {
      setNotice(`没能加入队列：${error instanceof Error ? error.message : String(error)}`);
      return { submitted: 0, remaining: [value] };
    } finally {
      setSubmitting(false);
    }
  };

  const retryJob = async (job: GenerationJob) => {
    try {
      await cardsApi.retry(job.id);
      await queryClient.invalidateQueries({ queryKey: ['queue'] });
    } catch (error) {
      setNotice(`重试失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const addToTodayMutation = useMutation({
    mutationFn: (card: DuplicateCardSummary) => cardsApi.addToToday(
      card.generationId,
      createInteractionKey('add-today')
    ),
    onSuccess: async (result) => {
      const queued = result.learning.queued;
      const planControlled = result.learning.planControlled;
      setNotice(queued
        ? `已加入今日卡片，并将 ${queued} 个可复习单元加入今日学习`
        : planControlled
          ? '已加入今日卡片；新学习单元仍按每日新卡上限进入计划'
          : '已加入今日卡片');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['card-engagement'] }),
        queryClient.invalidateQueries({ queryKey: ['learning'] }),
      ]);
      // A virtual date must exist before the archive can keep it selected.
      setSelectedFolder(result.engagement.learningDay.replaceAll('-', ''));
    },
    onError: (error) => setNotice(`加入今日失败：${error.message}`),
  });
  const openCard = (card: CardSelection, sequence: CardSelection[] = []) => {
    setSelectedCard(card);
    setCardSequence(sequence);
  };
  const openFile = (file: FolderFile, sequence: CardSelection[] = []) => {
    const baseName = file.sourceBaseFilename || file.file.replace(/\.html$/i, '');
    openCard({
      folder: file.sourceFolder || selectedFolder,
      baseName,
      title: file.title || baseName,
      cardType: cardTypeOf(file),
      generationId: file.generationId,
    }, sequence);
  };

  const openDuplicateCard = (card: DuplicateCardSummary) => {
    setSelectedFolder(card.folderName);
    openCard({
      folder: card.folderName,
      baseName: card.baseFilename,
      title: card.phrase,
      cardType: card.cardType,
      generationId: card.generationId,
    });
  };

  const openGeneratedResult = (job: GenerationJob) => {
    if (!job.resultFolder || !job.resultBaseFilename) return;
    setSelectedFolder(job.resultFolder);
    openCard({
      folder: job.resultFolder,
      baseName: job.resultBaseFilename,
      title: job.phraseNormalized || job.resultBaseFilename,
      cardType: job.jobType,
    });
    setQueueRoute(false);
  };

  const modalNavigation = useMemo<CardModalNavigation | undefined>(() => {
    if (!selectedCard || cardSequence.length < 2) return undefined;
    const idx = cardSequence.findIndex((item) => item.folder === selectedCard.folder && item.baseName === selectedCard.baseName);
    if (idx < 0) return undefined;
    const prev = cardSequence[idx - 1] || null;
    const next = cardSequence[idx + 1] || null;
    return {
      position: idx + 1,
      total: cardSequence.length,
      prevTitle: prev?.title || null,
      nextTitle: next?.title || null,
      onPrev: prev ? () => setSelectedCard(prev) : null,
      onNext: next ? () => setSelectedCard(next) : null,
    };
  }, [selectedCard, cardSequence]);

  useEffect(() => {
    if (!selectedCard || cardSequence.length < 2) return;
    const idx = cardSequence.findIndex((item) => item.folder === selectedCard.folder && item.baseName === selectedCard.baseName);
    if (idx < 0) return;
    for (const near of [cardSequence[idx - 1], cardSequence[idx + 1]]) {
      if (!near) continue;
      void queryClient.prefetchQuery({
        queryKey: ['card', near.folder, near.baseName],
        queryFn: () => cardsApi.card(near),
        staleTime: 60_000,
      });
    }
  }, [selectedCard, cardSequence, queryClient]);

  const healthServices = Array.isArray(healthQuery.data?.services)
    ? healthQuery.data.services
    : Object.values(healthQuery.data?.services || {});
  const deepSeekOffline = healthServices.some((service) => (
    /deepseek/i.test(String(service.name || '')) && ['offline', 'error', 'unhealthy'].includes(String(service.status || '').toLowerCase())
  ));
  const healthUnhealthy = healthQuery.isError
    || healthQuery.data?.status === 'unhealthy'
    || healthQuery.data?.system?.criticalOnline === false
    || deepSeekOffline;

  const deepSeekHealth = healthServices.find((service) => /deepseek/i.test(String(service.name || '')));
  const modelDetail = (deepSeekHealth as { details?: { model?: unknown } } | undefined)?.details?.model;
  // The model actually configured, as reported by the health check. The old
  // panel said "DeepSeek V4 Pro" as a literal while deepseek-flash was running.
  const modelName = typeof modelDetail === 'string' && modelDetail ? modelDetail : null;
  const sessionJobs = sessionJobIds
    .map((id) => jobs.find((job) => job.id === id) || sessionRegistryRef.current.get(id))
    .filter((job): job is GenerationJob => Boolean(job));
  const pendingSessionJobs = sessionJobs.filter((job) => job.status === 'queued' || job.status === 'running');
  const shortcutLabel = hydrated && /Mac|iPhone|iPad/u.test(navigator.platform || navigator.userAgent) ? '⌘K' : 'Ctrl K';

  const closeComposer = () => {
    setComposerOpen(false);
    window.requestAnimationFrame(() => composerTriggerRef.current?.focus({ preventScroll: true }));
  };

  // A header chip rather than a panel: the counts it used to repeat already
  // live in the queue dialog, and the queue is idle almost all the time.
  const queueChip = (
    <button
      className={`factory-queue-chip queue-status-${activeJob?.status || 'idle'}${queueUnavailable || queueRefreshFailed ? ' queue-status-warning' : ''}`}
      type="button"
      data-testid="react-queue-status"
      aria-busy={queueInitialLoading || queueRefreshing}
      aria-haspopup="dialog"
      title={`任务队列 · ${queueStatusLabel}`}
      onClick={() => setQueueRoute(true, activeJob?.id)}
    >
      <i />
      <span className="queue-current" role="status" aria-live="polite">
        <strong>{queueStatusLabel}</strong>
        <span>{queueStatusDescription}</span>
      </span>
    </button>
  );

  return (
    <ProductShell
      active="factory"
      title="Cards Factory"
      titleActions={(
        <>
          {queueChip}
          <button
            ref={composerTriggerRef}
            className={`primary factory-composer-trigger${composerOpen ? ' is-pressed' : ''}`}
            type="button"
            data-testid="factory-composer-trigger"
            aria-controls="qc-panel"
            aria-expanded={composerOpen}
            onMouseEnter={() => { void import('./QuickComposer'); }}
            onFocus={() => { void import('./QuickComposer'); }}
            onClick={() => (composerOpen ? closeComposer() : setComposerOpen(true))}
          >
            <Plus aria-hidden="true" /> 新建学习卡
          </button>
        </>
      )}
    >
      <div className={`factory-content-fill${composerOpen ? ' is-composing' : ''}`} data-testid="react-cards-factory">
        <Suspense fallback={null}><PracticeEntry /></Suspense>
        <div className="factory-workspace">
          <section className="factory-library-grid">
            <DateRail
              hydrated={hydrated}
              foldersQuery={foldersQuery}
              todayCardsQuery={todayCardsQuery}
              folders={folders}
              libraryMode={libraryMode}
              setLibraryMode={setLibraryMode}
              selectedFolder={selectedFolder}
              setSelectedFolder={setSelectedFolder}
            />

            <CardLibrary
              hydrated={hydrated}
              libraryMode={libraryMode}
              setLibraryMode={setLibraryMode}
              cardType={cardType}
              folders={folders}
              selectedFolder={selectedFolder}
              todayFolder={todayFolder}
              files={files}
              pendingSessionJobs={pendingSessionJobs}
              foldersQuery={foldersQuery}
              todayCardsQuery={todayCardsQuery}
              filesQuery={filesQuery}
              openFile={openFile}
              onOpenCard={openCard}
            />
          </section>
          {composerOpen && (
            <Suspense fallback={<aside id="qc-panel" className="surface qc-panel" role="status">正在打开新建面板…</aside>}>
              <QuickComposer
                cardType={cardType}
                onCardTypeChange={changeCardType}
                onClose={closeComposer}
                healthUnhealthy={healthUnhealthy}
                onRecheckHealth={() => void healthQuery.refetch()}
                modelName={modelName}
                submitting={submitting}
                onSubmit={submitLines}
                onCreateVersion={createVersion}
                onOpenDuplicate={openDuplicateCard}
                onAddToToday={(card) => addToTodayMutation.mutate(card)}
                addingToToday={addToTodayMutation.isPending}
                notice={notice}
                onDismissNotice={() => setNotice('')}
                sessionJobs={sessionJobs}
                allJobs={jobs}
                onOpenJob={openGeneratedResult}
                onRetryJob={(job) => void retryJob(job)}
                shortcutLabel={shortcutLabel}
              />
            </Suspense>
          )}
        </div>

        {queueOpen && <Suspense fallback={<span role="status">正在打开任务队列…</span>}><QueuePanel
          open={queueOpen}
          onClose={() => setQueueRoute(false)}
          jobs={jobs}
          summary={summary}
          selectedJobId={selectedQueueJobId}
          onSelectJob={(jobId) => setQueueRoute(true, jobId)}
          onOpenResult={openGeneratedResult}
        /></Suspense>}
        {selectedCard && (
          <DeferredCardModal
            selection={selectedCard}
            navigation={modalNavigation}
            onClose={() => { setSelectedCard(null); setCardSequence([]); }}
          />
        )}
      </div>
    </ProductShell>
  );
}
