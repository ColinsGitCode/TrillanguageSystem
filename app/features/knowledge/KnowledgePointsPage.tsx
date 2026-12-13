import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { Clock3, Search, Sparkles } from 'lucide-react';
import { ProductShell } from '../../components/ProductShell';
import { PageHeader } from '../../components/PageHeader';
import { ConfirmDialog } from '../../components/overlays';
import { DataRefreshStatus, PageState } from '../../components/states';
import { learningApi } from '../learning/learning-api';
import type { StudyItem } from '../learning/types';
import { knowledgeApi } from './knowledge-api';
import {
  apiCode,
  formatLookupTime,
  kindLabels,
  languageLabels,
  recentLookupStatus,
} from './knowledge-labels';
import { KnowledgeLearningPanel, KnowledgePointPanel } from './KnowledgePointDetail';
import type {
  KnowledgeKind,
  KnowledgeLanguage,
  KnowledgePointSummary,
  RecentKnowledgeLookup,
} from './types';

const DeferredKnowledgeResolutionView = lazy(async () => {
  const module = await import('./KnowledgeResolutionView');
  return { default: module.KnowledgeResolutionView };
});

export function KnowledgePointsPage() {
  const [routeParams, setRouteParams] = useSearchParams();
  const routeCaseId = Number(routeParams.get('case'));
  const initialCaseId = Number.isInteger(routeCaseId) && routeCaseId > 0 ? routeCaseId : null;
  const queryClient = useQueryClient();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [language, setLanguage] = useState<KnowledgeLanguage>('ja');
  const [kind, setKind] = useState<KnowledgeKind>('lexeme');
  const [selectedPointId, setSelectedPointId] = useState<number | null>(null);
  const [resolutionMode, setResolutionMode] = useState(routeParams.get('mode') === 'resolution');
  const [selectedCaseId, setSelectedCaseId] = useState<number | null>(initialCaseId);
  const [confirmItem, setConfirmItem] = useState<StudyItem | null>(null);
  const [actionMessage, setActionMessage] = useState('');

  const availabilityQuery = useQuery({
    queryKey: ['knowledge', 'availability'],
    queryFn: () => knowledgeApi.search('__three_lans_probe__'),
    retry: false,
  });
  const searchQuery = useQuery({
    queryKey: ['knowledge', 'search', query.trim(), language, kind],
    queryFn: () => knowledgeApi.search(query.trim(), language, kind),
    enabled: availabilityQuery.isSuccess && query.trim().length > 0,
  });
  const pointQuery = useQuery({
    queryKey: ['knowledge', 'point', selectedPointId],
    queryFn: () => knowledgeApi.point(selectedPointId!),
    enabled: selectedPointId !== null,
  });
  const resolutionCasesQuery = useQuery({
    queryKey: ['knowledge', 'resolution-cases', 'open'],
    queryFn: () => knowledgeApi.resolutionCases('open'),
    enabled: availabilityQuery.isSuccess,
  });
  const recentLookupsQuery = useQuery({
    queryKey: ['knowledge', 'recent-lookups'],
    queryFn: () => knowledgeApi.recentLookups(8),
    enabled: availabilityQuery.isSuccess,
  });
  const planQuery = useQuery({
    queryKey: ['learning', 'plan'],
    queryFn: learningApi.plan,
    enabled: availabilityQuery.isSuccess && Boolean(query.trim() || selectedPointId),
  });
  const queueQuery = useQuery({
    queryKey: ['learning', 'queue', 'today'],
    queryFn: learningApi.todayQueue,
    enabled: Boolean(selectedPointId && !resolutionMode),
  });
  const intentsQuery = useQuery({
    queryKey: ['learning', 'manual-intents', 'today'],
    queryFn: learningApi.todayManualIntents,
    enabled: Boolean(selectedPointId && !resolutionMode),
  });

  const studyItemIds = useMemo(() => [...new Set(
    (pointQuery.data?.point.evidence || [])
      .filter((evidence) => evidence.sourceKind === 'study_item')
      .map((evidence) => evidence.sourceRefId)
  )], [pointQuery.data?.point.evidence]);
  const itemQueries = useQueries({
    queries: studyItemIds.map((id) => ({
      queryKey: ['learning', 'item', id],
      queryFn: () => learningApi.item(id),
      retry: false,
    })),
  });
  const studyItems = itemQueries
    .map((result) => result.data?.item)
    .filter((item): item is StudyItem => Boolean(item));
  const queuedItemIds = new Set((queueQuery.data?.queue?.entries || []).map((entry) => entry.studyItemId));
  const intentByItem = new Map((intentsQuery.data?.intents || []).map((intent) => [intent.studyItemId, intent]));
  const resolutionCases = useMemo(() => resolutionCasesQuery.data?.resolutionCases || [], [resolutionCasesQuery.data]);
  const recentLookups = recentLookupsQuery.data?.lookups || [];

  const openResolution = useCallback((caseId: number | null = null, replace = false) => {
    setResolutionMode(true);
    setSelectedPointId(null);
    setSelectedCaseId(caseId);
    setRouteParams((current) => {
      const next = new URLSearchParams(current);
      next.set('mode', 'resolution');
      if (caseId) next.set('case', String(caseId));
      else next.delete('case');
      return next;
    }, { replace });
  }, [setRouteParams]);

  const closeResolution = useCallback((replace = false) => {
    setResolutionMode(false);
    setSelectedCaseId(null);
    setRouteParams((current) => {
      const next = new URLSearchParams(current);
      next.delete('mode');
      next.delete('case');
      return next;
    }, { replace });
  }, [setRouteParams]);

  useEffect(() => {
    const routeMode = routeParams.get('mode') === 'resolution';
    const routeId = Number(routeParams.get('case'));
    setResolutionMode(routeMode);
    setSelectedCaseId(routeMode && Number.isInteger(routeId) && routeId > 0 ? routeId : null);
  }, [routeParams]);

  useEffect(() => {
    if (!resolutionMode || selectedCaseId || !resolutionCases.length) return;
    setSelectedCaseId(resolutionCases[0].id);
  }, [resolutionCases, resolutionMode, selectedCaseId]);

  const lookupMutation = useMutation({
    mutationFn: (point?: KnowledgePointSummary) => knowledgeApi.lookup({
      eventKey: `lookup:${crypto.randomUUID()}`,
      inputText: point?.canonicalForm || query.trim(),
      language: point?.language || language,
      kindHint: point?.kind || kind,
      timeZone: planQuery.data?.profile.timeZone || 'Asia/Tokyo',
    }),
    onSuccess: async (data) => {
      await queryClient.invalidateQueries({ queryKey: ['knowledge', 'recent-lookups'] });
      if (data.lookup.point) {
        setSelectedPointId(data.lookup.point.id);
        closeResolution(true);
      } else {
        openResolution(data.lookup.resolutionCase?.id || null, true);
      }
    },
  });

  const addMutation = useMutation({
    mutationFn: (item: StudyItem) => learningApi.addManualIntent({
      intentKey: `manual:${crypto.randomUUID()}`,
      studyItemId: item.id,
      confirmed: true,
    }),
    onSuccess: async (data) => {
      setConfirmItem(null);
      setActionMessage(data.alreadyQueued ? '该学习单元已在今日队列。' : '已加入本次学习，不会改动原计划范围。');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['learning', 'queue', 'today'] }),
        queryClient.invalidateQueries({ queryKey: ['learning', 'manual-intents', 'today'] }),
      ]);
    },
    onError: (error) => {
      setConfirmItem(null);
      const code = apiCode(error);
      setActionMessage(code === 'LEARNING_MANUAL_INTENT_ALREADY_REVIEWED_TODAY'
        ? '这个单元今天已经学习过。'
        : code === 'LEARNING_MANUAL_INTENT_LIMIT_REACHED'
          ? '今天的额外学习容量已满。'
          : error instanceof Error ? error.message : '暂时无法加入本次学习。');
    },
  });

  const featureDisabled = availabilityQuery.isError && apiCode(availabilityQuery.error) === 'KG_FEATURE_DISABLED';
  const point = pointQuery.data?.point || null;
  const submitLookup = (event: React.FormEvent) => {
    event.preventDefault();
    if (query.trim() && !lookupMutation.isPending) lookupMutation.mutate(undefined);
  };
  const resumeRecentLookup = (lookup: RecentKnowledgeLookup) => {
    setQuery(lookup.inputText);
    setLanguage(lookup.language);
    setKind(lookup.kindHint);
    setActionMessage('');
    const resolvedPointId = lookup.point?.id || lookup.resolutionCase?.resolvedPointId || null;
    if (resolvedPointId) {
      setSelectedPointId(resolvedPointId);
      closeResolution(true);
      return;
    }
    if (lookup.resolutionCase?.status === 'open') {
      openResolution(lookup.resolutionCase.id, true);
      return;
    }
    setSelectedPointId(null);
    closeResolution(true);
    setActionMessage('这条历史查找已结束。你可以修改内容后重新查找。');
    searchInputRef.current?.focus();
  };

  return (
    <ProductShell active="knowledge" title="知识点查找">
      <div className="knowledge-page" data-testid="knowledge-points-page">
        <PageHeader
          className="surface knowledge-command-bar"
          testId="knowledge-page-header"
          eyebrow="知识点查找 · 明确查询"
          title="知识点查找"
          description="查找会帮助系统识别需要加强的内容，但不会直接改变复习时间。"
          actions={<form onSubmit={submitLookup}>
            <div className="knowledge-command-meta">
              <div className="knowledge-segments" aria-label="查找语言">
                {(Object.keys(languageLabels) as KnowledgeLanguage[]).map((value) => (
                  <button type="button" disabled={!availabilityQuery.isSuccess} aria-pressed={language === value} className={language === value ? 'selected' : ''} key={value} onClick={() => setLanguage(value)}>{languageLabels[value]}</button>
                ))}
              </div>
              <button
                className={resolutionMode ? 'knowledge-resolution-trigger selected' : 'knowledge-resolution-trigger'}
                type="button"
                disabled={!availabilityQuery.isSuccess}
                aria-pressed={resolutionMode}
                onClick={() => openResolution(resolutionCases[0]?.id || null)}
              >
                待确认 <span>{resolutionCases.length}</span>
              </button>
            </div>
            <label>
              <Search aria-hidden="true" />
              <input ref={searchInputRef} value={query} disabled={!availabilityQuery.isSuccess} onChange={(event) => setQuery(event.target.value)} placeholder="输入词语、短语或语法…" autoComplete="off" />
              <select value={kind} disabled={!availabilityQuery.isSuccess} onChange={(event) => setKind(event.target.value as KnowledgeKind)} aria-label="知识点类型">
                {(Object.keys(kindLabels) as KnowledgeKind[]).map((value) => <option key={value} value={value}>{kindLabels[value]}</option>)}
              </select>
              <button type="submit" disabled={!availabilityQuery.isSuccess || !query.trim() || lookupMutation.isPending}>{lookupMutation.isPending ? '查找中…' : '查找'}</button>
            </label>
          </form>}
        />

        {availabilityQuery.isLoading && !availabilityQuery.data ? (
          <PageState
            variant="loading"
            eyebrow="知识点查找"
            title="正在读取知识点工作台"
            description="正在读取查找能力、近期活动和待确认数量。"
            testId="knowledge-availability-loading"
          />
        ) : featureDisabled ? (
          <PageState
            variant="unavailable"
            eyebrow="知识点查找"
            title="当前工作区未开放知识点查找"
            description="Cards Factory 与学习复习仍可正常使用。"
            testId="knowledge-availability-disabled"
          />
        ) : availabilityQuery.isError ? (
          <PageState
            variant="error"
            eyebrow="知识点查找"
            title="知识点服务暂时无法读取"
            description="学习调度会继续按基础策略运行，现有知识点和查找记录没有被修改。"
            actions={<button className="primary" type="button" onClick={() => void availabilityQuery.refetch()}>重新读取</button>}
            testId="knowledge-availability-error"
          />
        ) : resolutionMode ? (
          <Suspense
            fallback={(
              <section className="surface knowledge-resolution-workflow" data-testid="knowledge-resolution-workbench">
                <p role="status">正在载入待确认项…</p>
              </section>
            )}
          >
            <DeferredKnowledgeResolutionView
              resolutionCases={resolutionCases}
              casesLoading={resolutionCasesQuery.isLoading}
              casesError={resolutionCasesQuery.isError}
              hasCasesData={Boolean(resolutionCasesQuery.data)}
              onRefetchCases={() => void resolutionCasesQuery.refetch()}
              selectedCaseId={selectedCaseId}
              onSelectCase={(caseId) => openResolution(caseId, true)}
              onClose={closeResolution}
              onResolvedPoint={(pointId, message) => {
                setSelectedPointId(pointId);
                closeResolution(true);
                setActionMessage(message);
              }}
              onDismissed={(message) => {
                closeResolution(true);
                setActionMessage(message);
              }}
            />
          </Suspense>
        ) : (
          <div className="knowledge-workbench">
            <aside className="surface knowledge-results">
              <header>
                <p className="eyebrow">{query.trim() ? '匹配结果' : '近期活动'}</p>
                <h2>{query.trim() ? '匹配结果' : '最近查找'}</h2>
                <span>{query.trim() ? searchQuery.data?.results.length || 0 : recentLookups.length}</span>
              </header>
              {!query.trim() && recentLookupsQuery.isLoading && !recentLookupsQuery.data && (
                <PageState variant="loading" title="正在读取最近查找" description="正在恢复可继续的查找记录。" compact />
              )}
              {!query.trim() && recentLookupsQuery.isError && !recentLookupsQuery.data && (
                <PageState
                  variant="error"
                  title="最近查找暂时无法读取"
                  description="历史记录没有被修改。"
                  actions={<button className="primary" type="button" onClick={() => void recentLookupsQuery.refetch()}>重试</button>}
                  compact
                  testId="knowledge-recent-error"
                />
              )}
              {!query.trim() && Boolean(recentLookupsQuery.data) && (
                <DataRefreshStatus
                  refreshing={recentLookupsQuery.isFetching && !recentLookupsQuery.isLoading}
                  failed={recentLookupsQuery.isError}
                  label="最近查找"
                  onRetry={() => void recentLookupsQuery.refetch()}
                  compact
                />
              )}
              {!query.trim() && !recentLookupsQuery.isLoading && !recentLookupsQuery.isError && recentLookups.length === 0 && (
                <div className="knowledge-recent-empty">
                  <Clock3 aria-hidden="true" />
                  <strong>还没有查找记录</strong>
                  <p>首次查找后，可以从这里继续上次内容。</p>
                </div>
              )}
              {query.trim() && searchQuery.isLoading && !searchQuery.data && <PageState variant="loading" title="正在匹配" description="正在查找规范形和相关词形。" compact />}
              {query.trim() && searchQuery.isError && !searchQuery.data && (
                <PageState
                  variant="error"
                  title="匹配结果暂时无法读取"
                  description="可以重试搜索，或稍后重新提交明确查找。"
                  actions={<button className="primary" type="button" onClick={() => void searchQuery.refetch()}>重试</button>}
                  compact
                  testId="knowledge-search-error"
                />
              )}
              {query.trim() && Boolean(searchQuery.data) && (
                <DataRefreshStatus
                  refreshing={searchQuery.isFetching && !searchQuery.isLoading}
                  failed={searchQuery.isError}
                  label="匹配结果"
                  onRetry={() => void searchQuery.refetch()}
                  compact
                />
              )}
              {query.trim() && !searchQuery.isError && searchQuery.data?.results.length === 0 && (
                <div className="knowledge-placeholder">
                  <Sparkles aria-hidden="true" />
                  <p>没有现成知识点。提交查找可按确定性规则创建或进入待确认。</p>
                </div>
              )}
              <div className="knowledge-result-list">
                {!query.trim() && recentLookups.map((lookup) => (
                  <button
                    key={lookup.id}
                    type="button"
                    data-testid={`knowledge-recent-${lookup.id}`}
                    onClick={() => resumeRecentLookup(lookup)}
                  >
                    <span>{languageLabels[lookup.language]} · {kindLabels[lookup.kindHint]} · {recentLookupStatus(lookup)}</span>
                    <strong>{lookup.inputText}</strong>
                    <small>{formatLookupTime(lookup.occurredAtUtc)}</small>
                  </button>
                ))}
                {query.trim() && (searchQuery.data?.results || []).map((result) => (
                  <button
                    key={result.id}
                    type="button"
                    className={selectedPointId === result.id ? 'selected' : ''}
                    onClick={() => {
                      setSelectedPointId(result.id);
                      closeResolution(true);
                    }}
                  >
                    <span>{languageLabels[result.language]} · {kindLabels[result.kind]}</span>
                    <strong>{result.canonicalForm}</strong>
                    {result.canonicalReading && <small>{result.canonicalReading}</small>}
                  </button>
                ))}
              </div>
            </aside>

            <KnowledgePointPanel
              point={point}
              hasQuery={Boolean(query.trim())}
              recentLookupCount={recentLookups.length}
              resolutionCaseCount={resolutionCases.length}
              onFocusSearch={() => searchInputRef.current?.focus()}
              onOpenResolution={() => openResolution(resolutionCases[0]?.id || null)}
            />

            <KnowledgeLearningPanel
              point={point}
              remainingCapacity={intentsQuery.data?.capacity.remaining ?? 0}
              actionMessage={actionMessage}
              studyItemCount={studyItemIds.length}
              studyItems={studyItems}
              planActive={planQuery.data?.plan?.status === 'active'}
              queuedItemIds={queuedItemIds}
              intentByItem={intentByItem}
              hasTodayLearning={Boolean(queueQuery.data?.queue || intentsQuery.data?.intents.length)}
              onRequestAdd={setConfirmItem}
            />
          </div>
        )}
      </div>

      {confirmItem && (
        <ConfirmDialog
          ariaLabel="加入本次学习"
          title="加入本次学习？"
          description={<p><strong>{confirmItem.source.title}</strong> 将只加入今天的队列，不修改学习计划范围，也不会立即改变后续复习日期。</p>}
          cancelLabel="暂不加入"
          confirmLabel="确认加入"
          pendingLabel="正在加入…"
          busy={addMutation.isPending}
          onCancel={() => setConfirmItem(null)}
          onConfirm={() => addMutation.mutate(confirmItem)}
        />
      )}
    </ProductShell>
  );
}
