import { useEffect, useMemo, useState } from 'react';
import { CalendarDays, LayoutGrid, List, Search, X } from 'lucide-react';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { DataRefreshStatus, PageState } from '../../components/states';
import { cardsApi } from '../../lib/cards/cards-api';
import {
  CARD_CONFIG,
  createInteractionKey,
  dateParts,
  filterAndSortFiles,
  type CardDensity,
  type CardSort,
  type LibraryMode,
} from './cards-factory-model';
import type { CardSelection, CardType, FolderFile, GenerationJob } from '../../lib/cards/types';

type CardLibraryProps = {
  hydrated: boolean;
  libraryMode: LibraryMode;
  setLibraryMode: (mode: LibraryMode) => void;
  cardType: CardType;
  folders: string[];
  selectedFolder: string;
  todayFolder: string;
  files: FolderFile[];
  pendingSessionJobs: GenerationJob[];
  foldersQuery: UseQueryResult<Awaited<ReturnType<typeof cardsApi.folders>>>;
  todayCardsQuery: UseQueryResult<Awaited<ReturnType<typeof cardsApi.todayCards>>>;
  filesQuery: UseQueryResult<Awaited<ReturnType<typeof cardsApi.files>>>;
  openFile: (file: FolderFile, sequence?: CardSelection[]) => void;
  onOpenCard: (card: CardSelection, sequence?: CardSelection[]) => void;
};

// The card library: the selected date's cards or a title search across all
// dates, with search, sort, density and the placeholders of cards still being
// generated today. Typed text settles into the all-cards query after 250 ms or
// on Enter; sort order and density are remembered in this browser.
export function CardLibrary({
  hydrated, libraryMode, setLibraryMode, cardType, folders, selectedFolder, todayFolder, files,
  pendingSessionJobs, foldersQuery, todayCardsQuery, filesQuery, openFile, onOpenCard,
}: CardLibraryProps) {
  const [historyPage, setHistoryPage] = useState(1);
  const [cardSearch, setCardSearch] = useState('');
  const [historyTerm, setHistoryTerm] = useState('');
  const [composing, setComposing] = useState(false);
  const searchPending = composing || historyTerm !== cardSearch.trim();
  useEffect(() => {
    if (composing || historyTerm === cardSearch.trim()) return;
    const timer = window.setTimeout(() => {
      setHistoryTerm(cardSearch.trim());
      setHistoryPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [cardSearch, composing, historyTerm]);

  const [cardSort, setCardSort] = useState<CardSort>('newest');
  const [cardDensity, setCardDensity] = useState<CardDensity>('comfortable');
  const [libraryPreferencesLoaded, setLibraryPreferencesLoaded] = useState(false);

  const historyQuery = useQuery({
    queryKey: ['history', historyTerm, historyPage],
    queryFn: ({ signal }) => cardsApi.history(historyTerm, historyPage, signal),
    enabled: hydrated && libraryMode === 'history' && !searchPending,
  });

  useEffect(() => {
    if (!hydrated) return;
    try {
      const saved = JSON.parse(localStorage.getItem('three-lans:factory-library-preferences') || 'null');
      if (saved?.density === 'comfortable' || saved?.density === 'compact') setCardDensity(saved.density);
      if (saved?.sort === 'newest' || saved?.sort === 'title' || saved?.sort === 'type') setCardSort(saved.sort);
    } catch {
      // Invalid browser preferences fall back to the stable default order.
    } finally {
      setLibraryPreferencesLoaded(true);
    }
  }, [hydrated]);

  useEffect(() => {
    if (!libraryPreferencesLoaded) return;
    localStorage.setItem('three-lans:factory-library-preferences', JSON.stringify({
      density: cardDensity,
      sort: cardSort,
    }));
  }, [cardDensity, cardSort, libraryPreferencesLoaded]);

  const visibleFiles = useMemo(
    () => filterAndSortFiles(files, cardSearch, cardSort),
    [cardSearch, cardSort, files],
  );
  const folderSequence = useMemo<CardSelection[]>(() => visibleFiles.map(({ file, type }) => {
    const baseName = file.sourceBaseFilename || file.file.replace(/\.html$/i, '');
    return {
      folder: file.sourceFolder || selectedFolder,
      baseName,
      title: file.title || baseName,
      cardType: type,
      generationId: file.generationId,
    };
  }), [visibleFiles, selectedFolder]);
  const historySequence = useMemo<CardSelection[]>(() => (historyQuery.data?.records || []).map((record) => ({
    folder: record.folder_name,
    baseName: record.base_filename,
    title: record.phrase,
    cardType: record.card_type || 'trilingual',
    generationId: record.id,
  })), [historyQuery.data?.records]);
  const fileCountKnown = Boolean(filesQuery.data && (files.length || todayCardsQuery.isSuccess))
    || (!selectedFolder && !folders.length && foldersQuery.isSuccess && todayCardsQuery.isSuccess);

  return (
    <article className={`surface card-library density-${cardDensity}`}>
      <header className="surface-heading">
        <div><p className="eyebrow">学习卡片</p><h2>卡片库</h2><span id="library-search-scope">{libraryMode === 'history' ? '范围：全部日期 · 按标题搜索' : `范围：${dateParts(selectedFolder).title || '当前日期'} · 按标题或类型搜索`}</span></div>
        {libraryMode === 'history' ? <b aria-label={historyQuery.data && !searchPending ? `共 ${historyQuery.data.pagination.total} 条` : '正在读取总数'}>{searchPending ? '…' : historyQuery.data?.pagination.total ?? '…'}</b> : !fileCountKnown ? <b aria-label="数量待确认">…</b> : <b aria-label={cardSearch.trim() ? `${visibleFiles.length} 条匹配，共 ${files.length} 条` : `共 ${files.length} 条`}>
          {cardSearch.trim() ? `${visibleFiles.length}/${files.length}` : files.length}
        </b>}
      </header>
      <div className="library-tabs" role="tablist" aria-label="搜索范围">
        {(['folders', 'history'] as const).map((mode, index) => (
          <button key={mode} id={`scope-${mode}`} type="button" role="tab" aria-controls="library-results"
            tabIndex={mode === libraryMode ? 0 : -1} aria-selected={mode === libraryMode}
            className={mode === libraryMode ? 'active' : ''} onClick={() => setLibraryMode(mode)}
            onKeyDown={(event) => {
              if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const next = event.key === 'Home' ? 'folders' : event.key === 'End' ? 'history' : index ? 'folders' : 'history';
              setLibraryMode(next);
              document.getElementById('scope-' + next)?.focus();
            }}>{mode === 'folders' ? '日期' : '全部卡片'}</button>
        ))}
      </div>
      <div className="card-library-toolbar" data-testid="factory-library-toolbar">
        <label className="card-library-search">
          <Search aria-hidden="true" />
          <input
            type="search"
            value={cardSearch}
            aria-label={libraryMode === 'history' ? '搜索全部卡片' : '搜索当前日期卡片'}
            aria-describedby="library-search-scope"
            placeholder={libraryMode === 'history' ? '搜索所有日期的卡片标题' : '搜索当前日期标题或卡片类型'}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={(event) => { setCardSearch(event.currentTarget.value); setComposing(false); }}
            onChange={(event) => {
              setCardSearch(event.target.value);
              if (!event.target.value) { setHistoryTerm(''); setHistoryPage(1); }
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing || composing || !cardSearch.trim()) return;
              setHistoryTerm(cardSearch.trim()); setHistoryPage(1);
              void cardsApi.recordEngagement({
                eventKey: createInteractionKey('library-search'),
                phrase: cardSearch.trim(),
                cardType,
                eventKind: 'library_search_submitted',
                sourceSurface: 'cards_factory',
                metadata: { scope: libraryMode, folder: libraryMode === 'folders' ? selectedFolder : null, resultCount: libraryMode === 'folders' ? visibleFiles.length : historyQuery.data?.pagination.total },
              }).catch(() => {});
            }}
          />
          {cardSearch && (
            <button type="button" aria-label="清除卡片搜索" onClick={() => { setCardSearch(''); setHistoryTerm(''); setHistoryPage(1); }}>
              <X aria-hidden="true" />
            </button>
          )}
        </label>
        {libraryMode === 'folders' ? <label className="card-library-sort">
          <span>排序</span>
          <select
            value={cardSort}
            aria-label="卡片排序"
            onChange={(event) => setCardSort(event.target.value as CardSort)}
          >
            <option value="newest">最近生成</option>
            <option value="title">标题</option>
            <option value="type">卡片类型</option>
          </select>
        </label> : <span className="card-library-order">按最近生成排序</span>}
        <div className="card-density-control" role="group" aria-label="卡片显示密度">
          <button
            type="button"
            aria-label="舒展显示"
            aria-pressed={cardDensity === 'comfortable'}
            title="舒展显示"
            onClick={() => setCardDensity('comfortable')}
          >
            <LayoutGrid aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="紧凑显示"
            aria-pressed={cardDensity === 'compact'}
            title="紧凑显示"
            onClick={() => setCardDensity('compact')}
          >
            <List aria-hidden="true" />
          </button>
        </div>
      </div>

      <div role="tabpanel" id="library-results" aria-labelledby={'scope-' + libraryMode}>
      {libraryMode === 'history' ? (
        <div className="history-results" data-testid="factory-history-results">
          <div className="card-file-grid history-items" data-testid="react-file-list">
            {searchPending || (historyQuery.isPending && !historyQuery.data) ? (
              <PageState variant="loading" title="正在读取全部卡片" description="正在搜索所有日期的卡片标题。" compact />
            ) : historyQuery.isError && !historyQuery.data ? (
              <PageState
                variant="error"
                title="全部卡片无法读取"
                description="现有卡片没有被修改。"
                actions={<button className="primary" type="button" onClick={() => void historyQuery.refetch()}>重试</button>}
                compact
              />
            ) : (
              <>
                <DataRefreshStatus
                  refreshing={historyQuery.isFetching && !historyQuery.isLoading}
                  failed={historyQuery.isError && Boolean(historyQuery.data)}
                  label="全部卡片"
                  onRetry={() => void historyQuery.refetch()}
                  compact
                />
                {historyQuery.data?.records.map((record, index) => (
                  <button key={record.id} type="button" className={`file-card type-${record.card_type || 'trilingual'}`} onClick={() => onOpenCard(historySequence[index], historySequence)}>
                    <span>{CARD_CONFIG[record.card_type || 'trilingual'].label}</span><strong>{record.phrase}</strong><small>{record.generation_date || record.folder_name}</small>
                  </button>
                ))}
                {!historyQuery.data?.records.length && <div className="empty-library"><Search aria-hidden="true" /><strong>全部卡片中没有匹配结果</strong><span>当前按标题搜索，请尝试其它关键词。</span>{cardSearch && <button type="button" onClick={() => { setCardSearch(''); setHistoryTerm(''); setHistoryPage(1); }}>清除搜索</button>}</div>}
              </>
            )}
          </div>
          <div className="history-pager">
            <button type="button" disabled={searchPending || !historyQuery.data?.pagination.hasPrev} onClick={() => setHistoryPage((page) => Math.max(1, page - 1))}>上一页</button>
            <span>{historyPage} / {historyQuery.data?.pagination.totalPages || 1}</span>
            <button type="button" disabled={searchPending || !historyQuery.data?.pagination.hasNext} onClick={() => setHistoryPage((page) => page + 1)}>下一页</button>
          </div>
        </div>
      ) : (!selectedFolder && (foldersQuery.isError || todayCardsQuery.isError)) || (selectedFolder && !files.length && todayCardsQuery.isError && !todayCardsQuery.data && !filesQuery.isError) ? (
        <PageState variant="error" title="无法确认卡片日期" description="请重新读取日期归档。" compact actions={<button onClick={() => { void foldersQuery.refetch(); void todayCardsQuery.refetch(); }}>重新读取</button>} />
      ) : (!selectedFolder && (!foldersQuery.isSuccess || !todayCardsQuery.isSuccess || folders.length > 0)) || (selectedFolder && (filesQuery.isPending || (!files.length && !filesQuery.isError && todayCardsQuery.isPending))) ? (
        <PageState variant="loading" title="正在读取卡片" description="正在恢复所选日期的卡片列表。" compact testId="factory-files-loading" />
      ) : filesQuery.isError && !filesQuery.data ? (
        <PageState
          variant="error"
          title="卡片列表暂时无法读取"
          description="卡片文件没有被修改。重新读取后再选择卡片。"
          actions={<button className="primary" type="button" onClick={() => void filesQuery.refetch()}>重新读取</button>}
          compact
          testId="factory-files-error"
        />
      ) : (
        <>
          <DataRefreshStatus
            refreshing={filesQuery.isFetching && !filesQuery.isLoading}
            failed={filesQuery.isError && Boolean(filesQuery.data)}
            label="卡片列表"
            onRetry={() => void filesQuery.refetch()}
            compact
            testId="factory-files-refresh-status"
          />
          <div className="card-file-grid" data-testid="react-file-list">
            {selectedFolder === todayFolder && pendingSessionJobs.map((job) => (
              <div
                key={`pending-${job.id}`}
                className={`file-card is-pending type-${job.jobType}${job.status === 'queued' ? ' is-queued' : ''}`}
                data-testid="factory-pending-card"
              >
                <span>{CARD_CONFIG[job.jobType]?.label || '学习卡'}</span>
                <strong>{job.phraseNormalized}</strong>
                <small>{job.status === 'running' ? '生成中' : '排队中'}</small>
                <i className="file-card-progress" aria-hidden="true" />
              </div>
            ))}
            {visibleFiles.map(({ file, type }) => {
              return (
                <button key={`${file.sourceFolder || selectedFolder}/${file.file}`} type="button" className={`file-card type-${type}`} onClick={() => openFile(file, folderSequence)}>
                  <span>{file.resurfacedToday ? '今日再次学习' : CARD_CONFIG[type].label}</span><strong>{file.title || file.file}</strong>
                </button>
              );
            })}
          </div>
          {!files.length && (selectedFolder !== todayFolder || todayCardsQuery.isSuccess) && !(selectedFolder === todayFolder && pendingSessionJobs.length > 0) && <div className="empty-library"><CalendarDays aria-hidden="true" /><strong>{selectedFolder ? '这个日期还没有学习卡' : '还没有学习卡'}</strong><span>点右上角的“新建学习卡”创建第一张。</span></div>}
          {files.length > 0 && !visibleFiles.length && (
            <div className="empty-library is-filtered">
              <Search aria-hidden="true" />
              <strong>没有匹配卡片</strong>
              <span>仅搜索 {dateParts(selectedFolder).title}，其它日期可能有匹配卡片。</span>
              <button className="primary" type="button" onClick={() => { setLibraryMode('history'); setHistoryPage(1); }}>在全部卡片中搜索</button>
              <button type="button" onClick={() => { setCardSearch(''); setHistoryTerm(''); setHistoryPage(1); }}>清除搜索</button>
            </div>
          )}
        </>
      )}
      </div>
    </article>
  );
}
