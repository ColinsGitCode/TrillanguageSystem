import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { UseQueryResult } from '@tanstack/react-query';
import { DataRefreshStatus, PageState } from '../../components/states';
import type { cardsApi } from '../../lib/cards/cards-api';
import { dateParts, groupFoldersByMonth, type LibraryMode } from './cards-factory-model';

type DateRailProps = {
  hydrated: boolean;
  foldersQuery: UseQueryResult<Awaited<ReturnType<typeof cardsApi.folders>>>;
  todayCardsQuery: UseQueryResult<Awaited<ReturnType<typeof cardsApi.todayCards>>>;
  folders: string[];
  libraryMode: LibraryMode;
  setLibraryMode: (mode: LibraryMode) => void;
  selectedFolder: string;
  setSelectedFolder: (folder: string) => void;
};

// The date archive rail: months that expand into their days. The two newest
// months start open, a month opens when a new date appears in it, and the
// selected date's month always stays open.
export function DateRail({
  hydrated, foldersQuery, todayCardsQuery, folders, libraryMode, setLibraryMode, selectedFolder, setSelectedFolder,
}: DateRailProps) {
  const [expandedDateGroups, setExpandedDateGroups] = useState<Set<string>>(new Set());
  const dateGroupsInitializedRef = useRef(false);
  const knownFoldersRef = useRef<Set<string>>(new Set());
  const groupedFolders = useMemo(() => groupFoldersByMonth(folders), [folders]);

  useEffect(() => {
    // Today activity can arrive before the archive; do not treat its first snapshot as newly added dates.
    if (!foldersQuery.data || !groupedFolders.length) return;
    const available = new Set(groupedFolders.map(([group]) => group));
    const selectedGroup = selectedFolder ? dateParts(selectedFolder).group : null;
    const addedGroups = folders
      .filter((folder) => !knownFoldersRef.current.has(folder))
      .map((folder) => dateParts(folder).group);
    knownFoldersRef.current = new Set(folders);
    setExpandedDateGroups((current) => {
      const next = new Set([...current].filter((group) => available.has(group)));
      if (!dateGroupsInitializedRef.current) {
        groupedFolders.slice(0, 2).forEach(([group]) => next.add(group));
        dateGroupsInitializedRef.current = true;
      } else {
        addedGroups.forEach((group) => next.add(group));
      }
      if (selectedGroup && available.has(selectedGroup)) next.add(selectedGroup);
      return next;
    });
  }, [folders, foldersQuery.data, groupedFolders, selectedFolder]);

  return (
    <aside className="surface date-rail">
      <div className="date-groups" data-testid="react-folder-list">
        <div className="rail-heading"><p className="eyebrow">日期归档</p><h2>日期</h2><span>{foldersQuery.data && todayCardsQuery.data ? folders.length : '—'}</span></div>
        {(!hydrated || foldersQuery.isPending) && !foldersQuery.data ? (
          <PageState variant="loading" title="加载日期…" description="正在读取归档。" compact testId="factory-folders-loading" />
        ) : foldersQuery.isError && !foldersQuery.data ? (
          <PageState
            variant="error"
            title="日期归档无法读取"
            description="卡片文件没有被修改。"
            actions={<button className="primary" type="button" onClick={() => void foldersQuery.refetch()}>重试</button>}
            compact
            testId="factory-folders-error"
          />
        ) : (
          <>
            <DataRefreshStatus
              refreshing={foldersQuery.isFetching && !foldersQuery.isLoading}
              failed={foldersQuery.isError && Boolean(foldersQuery.data)}
              label="日期归档"
              onRetry={() => void foldersQuery.refetch()}
              compact
            />
            {groupedFolders.map(([group, items]) => {
              const expanded = expandedDateGroups.has(group);
              return (
                <section key={group} className={expanded ? 'is-expanded' : 'is-collapsed'}>
                  <h3>
                    <button
                      type="button"
                      className="date-group-toggle"
                      aria-expanded={expanded}
                      aria-label={`${expanded ? '收起' : '展开'} ${group}`}
                      onClick={() => setExpandedDateGroups((current) => {
                        const next = new Set(current);
                        if (next.has(group)) next.delete(group);
                        else next.add(group);
                        return next;
                      })}
                    >
                      <span>{group}</span>
                      <small>{items.length} 天</small>
                      <ChevronDown aria-hidden="true" />
                    </button>
                  </h3>
                  {expanded && (
                    <div>
                      {items.sort((a, b) => b.folder.localeCompare(a.folder)).map((item) => (
                        <button
                          key={item.folder}
                          type="button"
                          className={libraryMode === 'folders' && selectedFolder === item.folder ? 'active' : ''}
                          aria-pressed={libraryMode === 'folders' && selectedFolder === item.folder}
                          title={item.title}
                          aria-label={`日期 ${item.title}`}
                          onClick={() => { setSelectedFolder(item.folder); setLibraryMode('folders'); }}
                        >{item.day}</button>
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
            {!folders.length && <div className="empty-copy">{todayCardsQuery.isPending ? '正在确认今日卡片…' : todayCardsQuery.isError ? '今日卡片暂不可读' : '暂无卡片日期'}</div>}
          </>
        )}
      </div>
    </aside>
  );
}
