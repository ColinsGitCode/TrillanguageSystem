import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import {
  BookOpen,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Newspaper,
  Play,
  Plus,
  Repeat,
  Search,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import { ProductShell } from '../../components/ProductShell';
import { PageHeader } from '../../components/PageHeader';
import { PageState } from '../../components/states';
import { publishShellActivity, publishShellFeedback } from '../../components/shell';
import { ApiError } from '../../lib/api/client';
import { cardsApi } from '../../lib/cards/cards-api';
import { workspaceRuntimeApi } from '../../lib/runtime/workspace';
import { inferSelectionTtsLanguage } from '../../lib/selection-tts/selection-tts';
import { briefApi } from './brief-api';
import { BriefSelectionLookup, type BriefLookupTarget } from './BriefSelectionLookup';
import { BriefStoryCard } from './BriefStoryCard';
import { useBriefAudio, type BriefAudioTrack } from './useBriefAudio';
import type { BriefDisplayMode } from './types';

function apiCode(error: unknown) {
  if (!(error instanceof ApiError) || !error.payload || typeof error.payload !== 'object') return '';
  return 'code' in error.payload ? String((error.payload as { code?: unknown }).code || '') : '';
}

// 409 from POST /api/generation-jobs: a card already exists, or the phrase is already queued.
function duplicateKind(error: unknown): 'library' | 'queued' | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  if (apiCode(error) === 'CARD_DUPLICATE_EXISTS') return 'library';
  if (error.message === 'duplicate_active_generation_job') return 'queued';
  return null;
}

// The selected text as read, without the furigana that <rt> adds when 注音 is on.
function selectedTextWithoutReadings(selection: Selection) {
  if (!selection.rangeCount) return '';
  const fragment = selection.getRangeAt(0).cloneContents();
  fragment.querySelectorAll('rt, rp').forEach((node) => node.remove());
  return fragment.textContent || '';
}

const HAN_ONLY = /^[\p{Script=Han}々〆ヵヶ\s]+$/u;

function formatGeneratedAt(value: string) {
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'Asia/Tokyo',
  }).format(dt);
}

const DISPLAY_OPTIONS: Array<{ id: BriefDisplayMode; label: string }> = [
  { id: 'bilingual', label: '中英双语' },
  { id: 'zh', label: '中文' },
  { id: 'en', label: 'English' },
];

export function DailyBriefPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedDate = searchParams.get('date') || '';
  const [displayMode, setDisplayMode] = useState<BriefDisplayMode>('bilingual');
  const [showReading, setShowReading] = useState(true);
  const [archiveQuery, setArchiveQuery] = useState('');
  const [savedPhrases, setSavedPhrases] = useState<Set<string>>(() => new Set());
  const [knownLibraryPhrases, setKnownLibraryPhrases] = useState<Set<string>>(() => new Set());
  const [savingPhrase, setSavingPhrase] = useState<string | null>(null);
  const [lookupTarget, setLookupTarget] = useState<BriefLookupTarget | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const audio = useBriefAudio();

  const runtimeQuery = useQuery({
    queryKey: ['runtime'],
    queryFn: workspaceRuntimeApi.get,
    staleTime: 60_000,
  });
  const latestQuery = useQuery({
    queryKey: ['brief', 'latest'],
    queryFn: briefApi.latest,
    retry: false,
  });
  const dateQuery = useQuery({
    queryKey: ['brief', 'date', requestedDate],
    queryFn: () => briefApi.byDate(requestedDate),
    enabled: Boolean(requestedDate) && latestQuery.isSuccess,
    retry: false,
  });
  const trimmedArchiveQuery = archiveQuery.trim();
  const searchQuery = useQuery({
    queryKey: ['brief', 'search', trimmedArchiveQuery],
    queryFn: () => briefApi.search(trimmedArchiveQuery),
    enabled: latestQuery.isSuccess && trimmedArchiveQuery.length > 0,
    retry: false,
  });

  const activeBrief = requestedDate ? (dateQuery.data?.brief || null) : (latestQuery.data?.brief || null);
  const libraryPhrases = useMemo(() => new Set([
    ...((requestedDate ? dateQuery.data?.existingPhrases : latestQuery.data?.existingPhrases) || []),
    ...knownLibraryPhrases,
  ]), [dateQuery.data?.existingPhrases, knownLibraryPhrases, latestQuery.data?.existingPhrases, requestedDate]);
  const availableDates = useMemo(() => latestQuery.data?.availableDates || [], [latestQuery.data]);
  const currentDate = activeBrief?.date || requestedDate || availableDates[0] || '';
  // A search hit can be older than the dates the list returns; keep it navigable.
  const navDates = useMemo(() => (
    !currentDate || availableDates.includes(currentDate)
      ? availableDates
      : [...availableDates, currentDate].sort((a, b) => b.localeCompare(a))
  ), [availableDates, currentDate]);
  const currentIndex = currentDate ? navDates.indexOf(currentDate) : -1;
  const newerDate = currentIndex > 0 ? navDates[currentIndex - 1] : null;
  const olderDate = currentIndex >= 0 && currentIndex < navDates.length - 1 ? navDates[currentIndex + 1] : null;
  const canSaveCard = runtimeQuery.data?.workspace.access === 'read-write';

  const selectDate = (date: string) => {
    audio.stop();
    setLookupTarget(null);
    setArchiveQuery('');
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (!date || date === availableDates[0]) next.delete('date');
      else next.set('date', date);
      return next;
    });
  };

  const jaNormalTracks = useMemo<BriefAudioTrack[]>(() => (
    (activeBrief?.items || []).map((story) => ({
      id: `story-${story.id}-ja-normal`,
      label: `${story.id} 日语正常`,
      text: story.nhkQuote.ja,
      language: 'ja',
      speed: 1,
    }))
  ), [activeBrief]);

  const jaSlowTracks = useMemo<BriefAudioTrack[]>(() => (
    (activeBrief?.items || []).map((story) => ({
      id: `story-${story.id}-ja-slow`,
      label: `${story.id} 日语慢速`,
      text: story.nhkQuote.ja,
      language: 'ja',
      speed: 0.8,
    }))
  ), [activeBrief]);

  const enTracks = useMemo<BriefAudioTrack[]>(() => (
    (activeBrief?.items || []).map((story) => ({
      id: `story-${story.id}-en`,
      label: `${story.id} 英文`,
      text: story.headlineEn,
      language: 'en',
      speed: 1,
    }))
  ), [activeBrief]);

  useEffect(() => {
    if (!jaNormalTracks.length) return;
    audio.prewarm([...jaNormalTracks.slice(0, 2), ...enTracks.slice(0, 2)]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- prewarm once per loaded brief date
  }, [activeBrief?.date]);

  const inspectSelection = useCallback(() => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !contentRef.current) return;
    const anchorNode = selection.anchorNode;
    if (!anchorNode || !contentRef.current.contains(anchorNode)) return;
    const raw = selectedTextWithoutReadings(selection).replace(/\s+/g, ' ').trim();
    if (!raw || raw.length > 48) return;
    // Kanji alone could be Chinese or Japanese; trust it only inside Japanese text.
    const anchorElement = anchorNode instanceof Element ? anchorNode : anchorNode.parentElement;
    const hostLang = anchorElement?.closest('[lang]')?.getAttribute('lang') || '';
    const language = inferSelectionTtsLanguage(raw)
      ?? (hostLang.startsWith('ja') && HAN_ONLY.test(raw) ? 'ja' : null);
    if (!language) return;
    setLookupTarget({ text: raw, language });
  }, []);

  const handleSaveCard = async (phrase: string) => {
    const clean = phrase.trim();
    if (!clean || savingPhrase) return;
    setSavingPhrase(clean);
    try {
      const result = await cardsApi.enqueue({
        phrase: clean,
        cardType: 'trilingual',
        sourceMode: 'input',
      });
      setSavedPhrases((prev) => new Set(prev).add(clean));
      publishShellFeedback({
        tone: 'success',
        message: `已将「${clean.slice(0, 24)}${clean.length > 24 ? '…' : ''}」加入三语制卡队列`,
      });
      if (result.job?.id) {
        publishShellActivity({
          id: String(result.job.id),
          kind: 'generation-job',
          status: 'queued',
          title: clean.slice(0, 48),
          summary: '来自每日时政 · 正在生成三语学习卡',
          href: '/',
          source: 'generation',
        });
      }
    } catch (error) {
      const duplicate = duplicateKind(error);
      if (duplicate === 'library') {
        setKnownLibraryPhrases((prev) => new Set(prev).add(clean));
        publishShellFeedback({
          tone: 'info',
          message: '卡片库里已经有这张三语卡，可以直接去 Cards Factory 查看。',
        });
      } else if (duplicate === 'queued') {
        setSavedPhrases((prev) => new Set(prev).add(clean));
        publishShellFeedback({
          tone: 'info',
          message: '这个词条已经在制卡队列里，生成好后会出现在卡片库。',
        });
      } else {
        publishShellFeedback({
          tone: 'error',
          message: error instanceof Error ? error.message : '暂时无法提交制卡任务。',
        });
      }
    } finally {
      setSavingPhrase(null);
    }
  };

  const disabled = latestQuery.isError && apiCode(latestQuery.error) === 'DAILY_BRIEF_DISABLED';
  const loading = latestQuery.isLoading || (Boolean(requestedDate) && dateQuery.isLoading);
  const failed = (latestQuery.isError && !disabled) || (Boolean(requestedDate) && dateQuery.isError);

  return (
    <ProductShell active="brief" title="每日时政">
      <div className="brief-page" data-testid="daily-brief-page">
        <PageHeader
          className="surface brief-masthead"
          testId="brief-page-header"
          eyebrow="NHK 政治 × BBC News · 每日双语晨报"
          title="每日日本时政综述"
          description="结合 NHK 本土政治细节与 BBC 英文国际视角；划词可查本地词典，支持核心句连播跟读与一键沉淀为三语学习卡。"
          actions={navDates.length > 0 ? (
            <div className="brief-controls">
              <div className="brief-controls-row">
                <div className="brief-date-nav" aria-label="切换日期">
                  <button
                    type="button"
                    aria-label="上一期"
                    disabled={!olderDate}
                    onClick={() => olderDate && selectDate(olderDate)}
                  >
                    <ChevronLeft aria-hidden="true" />
                  </button>
                  <label className="brief-date-select">
                    <CalendarDays aria-hidden="true" />
                    <select
                      aria-label="选择时政综述日期"
                      value={currentDate}
                      onChange={(event) => selectDate(event.target.value)}
                    >
                      {navDates.map((date) => (
                        <option key={date} value={date}>{date}</option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    aria-label="下一期"
                    disabled={!newerDate}
                    onClick={() => newerDate && selectDate(newerDate)}
                  >
                    <ChevronRight aria-hidden="true" />
                  </button>
                </div>
                <label className="brief-archive-search">
                  <Search aria-hidden="true" />
                  <input
                    type="search"
                    value={archiveQuery}
                    onChange={(event) => setArchiveQuery(event.target.value)}
                    placeholder="搜历史期数（如：非核三原則、G20）"
                    aria-label="搜索历史时政综述"
                  />
                  {archiveQuery && (
                    <button
                      type="button"
                      className="brief-search-clear"
                      aria-label="清空搜索"
                      onClick={() => setArchiveQuery('')}
                    >
                      <X aria-hidden="true" />
                    </button>
                  )}
                </label>
              </div>
              <div className="brief-mode-bar">
                <div className="brief-segments" role="group" aria-label="显示语言">
                  {DISPLAY_OPTIONS.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={displayMode === option.id}
                      className={displayMode === option.id ? 'selected' : ''}
                      onClick={() => setDisplayMode(option.id)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className={showReading ? 'brief-reading-toggle selected' : 'brief-reading-toggle'}
                  aria-pressed={showReading}
                  onClick={() => setShowReading((v) => !v)}
                >
                  注音 {showReading ? '开' : '关'}
                </button>
              </div>
            </div>
          ) : undefined}
        />

        {trimmedArchiveQuery && (
          <section className="surface brief-search-panel" aria-label="历史期数搜索结果" data-testid="brief-search-results">
            <div className="brief-section-heading">
              <h3>搜索「{trimmedArchiveQuery}」</h3>
              <span>
                {searchQuery.isLoading
                  ? '正在搜索…'
                  : `找到 ${searchQuery.data?.briefs.length || 0} 期相关综述`}
              </span>
            </div>
            {searchQuery.isError && <p className="brief-lookup-status">搜索暂不可用，请稍后重试。</p>}
            {!searchQuery.isLoading && !searchQuery.isError && (searchQuery.data?.briefs.length || 0) === 0 && (
              <p className="brief-lookup-status">历史综述里还没有匹配该关键词的报道。</p>
            )}
            <div className="brief-search-list">
              {(searchQuery.data?.briefs || []).map((match) => (
                <button
                  key={match.date}
                  type="button"
                  className={match.date === currentDate ? 'brief-search-hit selected' : 'brief-search-hit'}
                  onClick={() => selectDate(match.date)}
                >
                  <div>
                    <span className="brief-search-date">{match.date}</span>
                    <strong>{match.title}</strong>
                  </div>
                  {match.matchSnippet && <small>{match.matchSnippet}</small>}
                </button>
              ))}
            </div>
          </section>
        )}

        {loading ? (
          <PageState
            variant="loading"
            eyebrow="每日时政"
            title="正在读取当日 NHK・BBC 综述"
            description="正在载入最新一期的时政要点与词汇卡。"
            testId="brief-loading"
          />
        ) : disabled ? (
          <PageState
            variant="unavailable"
            eyebrow="每日时政"
            title="当前工作区未开放每日时政"
            description="个人工作区启用后可按天查阅 NHK・BBC 双语综述。"
            testId="brief-disabled"
          />
        ) : failed ? (
          <PageState
            variant="error"
            eyebrow="每日时政"
            title="暂时无法读取该期时政综述"
            description="可以先切换其他日期，或稍后重试读取。"
            actions={(
              <button
                type="button"
                className="primary"
                onClick={() => {
                  if (requestedDate) void dateQuery.refetch();
                  else void latestQuery.refetch();
                }}
              >
                重新读取
              </button>
            )}
            testId="brief-error"
          />
        ) : !activeBrief ? (
          <PageState
            variant="empty"
            eyebrow="每日时政"
            title="还没有已发布的时政综述"
            description="X86-MAC 每天早上 07:50 自动汇总 NHK 政治与 BBC News 并推送到这里。"
            testId="brief-empty"
          />
        ) : (
          <div className="brief-content" ref={contentRef} onMouseUp={inspectSelection}>
            <section className="surface brief-overview-card" data-testid="brief-overview">
              <div className="brief-issue-meta">
                <span><Newspaper aria-hidden="true" /> {activeBrief.date} · {activeBrief.timeZone}</span>
                <span>更新于 {formatGeneratedAt(activeBrief.generatedAtUtc)} JST</span>
                <span>{activeBrief.items.length} 条要闻 · {activeBrief.vocabulary.length} 组政治词</span>
              </div>
              <h2>{activeBrief.title}</h2>
              <div className="brief-overview-grid">
                {displayMode !== 'en' && (
                  <div>
                    <p className="brief-sublabel">今日政坛主线</p>
                    <p>{activeBrief.overview.zh}</p>
                  </div>
                )}
                {displayMode !== 'zh' && (
                  <div>
                    <p className="brief-sublabel">Today&apos;s Overview</p>
                    <p className="brief-en-text">{activeBrief.overview.en}</p>
                  </div>
                )}
              </div>

              <div className="brief-listen-strip" data-testid="brief-listen-strip">
                <span className="brief-listen-label">整期听读 {activeBrief.items.length} 句</span>
                <div className="brief-listen-buttons">
                  <button
                    type="button"
                    className={audio.state.sequenceMode === 'ja-normal' ? 'active' : ''}
                    onClick={() => audio.playSequence(jaNormalTracks, 'ja-normal')}
                  >
                    {audio.state.sequenceMode === 'ja-normal' ? <Square aria-hidden="true" /> : <Play aria-hidden="true" />}
                    日语正常
                  </button>
                  <button
                    type="button"
                    className={audio.state.sequenceMode === 'ja-slow' ? 'active' : ''}
                    onClick={() => audio.playSequence(jaSlowTracks, 'ja-slow')}
                  >
                    {audio.state.sequenceMode === 'ja-slow' ? <Square aria-hidden="true" /> : <Play aria-hidden="true" />}
                    日语慢速
                  </button>
                  <button
                    type="button"
                    className={audio.state.sequenceMode === 'ja-shadow' ? 'active' : ''}
                    onClick={() => audio.playSequence(jaNormalTracks, 'ja-shadow')}
                  >
                    {audio.state.sequenceMode === 'ja-shadow' ? <Square aria-hidden="true" /> : <Repeat aria-hidden="true" />}
                    跟读停顿
                  </button>
                  <button
                    type="button"
                    className={audio.state.sequenceMode === 'en' ? 'active' : ''}
                    onClick={() => audio.playSequence(enTracks, 'en')}
                  >
                    {audio.state.sequenceMode === 'en' ? <Square aria-hidden="true" /> : <Play aria-hidden="true" />}
                    英文速听
                  </button>
                </div>
                {audio.state.phase !== 'idle' && (
                  <span className="brief-listen-status" role="status">
                    {audio.state.phase === 'loading'
                      ? '正在准备音频…'
                      : audio.state.phase === 'pausing'
                        ? `跟读停顿中 (${audio.state.sequenceIndex}/${audio.state.sequenceTotal})`
                        : audio.state.sequenceMode !== 'none'
                          ? `正在播报 ${audio.state.sequenceIndex} / ${audio.state.sequenceTotal}`
                          : '正在播报…'}
                  </span>
                )}
                {audio.state.error && <span className="brief-listen-error" role="alert">{audio.state.error}</span>}
              </div>
            </section>

            <section className="brief-stories-section" aria-label="核心时政要闻">
              <div className="brief-section-heading">
                <h3>核心时政要闻</h3>
                <span>NHK 本土主线 · 英文对照 · 划词可查词典</span>
              </div>
              <div className="brief-story-list">
                {activeBrief.items.map((story) => (
                  <BriefStoryCard
                    key={story.id}
                    story={story}
                    displayMode={displayMode}
                    showReading={showReading}
                    audioState={audio.state}
                    libraryPhrases={libraryPhrases}
                    savedPhrases={savedPhrases}
                    savingPhrase={savingPhrase}
                    canSaveCard={canSaveCard}
                    onPlay={audio.playClip}
                    onSaveCard={(phrase) => void handleSaveCard(phrase)}
                  />
                ))}
              </div>
            </section>

            {activeBrief.bbcDigest.length > 0 && (
              <section className="surface brief-bbc-section" aria-label="BBC 英文视角补充">
                <div className="brief-section-heading">
                  <h3>BBC 英文视角补充</h3>
                  <span>Japan &amp; 周边国际报道</span>
                </div>
                <div className="brief-bbc-grid">
                  {activeBrief.bbcDigest.map((entry, idx) => {
                    const clipId = `bbc-${idx}`;
                    const playing = audio.state.activeId === clipId && audio.state.phase !== 'idle';
                    return (
                      <article key={entry.url} className="brief-bbc-card">
                        <div className="brief-bbc-card-head">
                          <span className="brief-source-pill is-bbc">BBC News</span>
                          {entry.publishedAt && <small>{entry.publishedAt}</small>}
                        </div>
                        <h4>{entry.title}</h4>
                        {displayMode !== 'en' && <p className="brief-summary-zh">{entry.summaryZh}</p>}
                        {displayMode !== 'zh' && <p className="brief-summary-en">{entry.summaryEn}</p>}
                        <div className="brief-bbc-card-foot">
                          <button
                            type="button"
                            className={playing ? 'brief-audio-btn active' : 'brief-audio-btn'}
                            onClick={() => audio.playClip({
                              id: clipId,
                              label: entry.title,
                              text: entry.title,
                              language: 'en',
                              speed: 1,
                            })}
                          >
                            {playing ? <Square aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
                            听英文标题
                          </button>
                          <a href={entry.url} target="_blank" rel="noopener noreferrer">
                            阅读 BBC 原文 <ExternalLink aria-hidden="true" />
                          </a>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            )}

            {activeBrief.vocabulary.length > 0 && (
              <section className="surface brief-vocab-section" aria-label="今日日英中政治词汇卡">
                <div className="brief-section-heading">
                  <h3>今日日・英・中政治词汇卡</h3>
                  <span>点击朗读、查本地词典或一键入库生成三语学习卡</span>
                </div>
                <div className="brief-vocab-list">
                  {activeBrief.vocabulary.map((entry, idx) => {
                    const jaId = `vocab-${idx}-ja`;
                    const enId = `vocab-${idx}-en`;
                    const inLibrary = libraryPhrases.has(entry.ja);
                    const saved = savedPhrases.has(entry.ja);
                    const saving = savingPhrase === entry.ja;
                    return (
                      <div key={`${entry.ja}-${idx}`} className="brief-vocab-row">
                        <div className="brief-vocab-term">
                          <strong lang="ja">{entry.ja}</strong>
                          {showReading && <small lang="ja">{entry.reading}</small>}
                        </div>
                        <div className="brief-vocab-en">{entry.en}</div>
                        <div className="brief-vocab-zh">
                          <span>{entry.zh}</span>
                          <small>{entry.context}</small>
                        </div>
                        <div className="brief-vocab-actions">
                          <button
                            type="button"
                            className={audio.state.activeId === jaId && audio.state.phase !== 'idle' ? 'brief-audio-btn active' : 'brief-audio-btn'}
                            aria-label={`朗读日语 ${entry.ja}`}
                            onClick={() => audio.playClip({ id: jaId, label: entry.ja, text: entry.ja, language: 'ja', speed: 1 })}
                          >
                            <Volume2 aria-hidden="true" />日
                          </button>
                          <button
                            type="button"
                            className={audio.state.activeId === enId && audio.state.phase !== 'idle' ? 'brief-audio-btn active' : 'brief-audio-btn'}
                            aria-label={`朗读英语 ${entry.en}`}
                            onClick={() => audio.playClip({ id: enId, label: entry.en, text: entry.en, language: 'en', speed: 1 })}
                          >
                            <Volume2 aria-hidden="true" />英
                          </button>
                          <button
                            type="button"
                            className="brief-audio-btn"
                            aria-label={`查词 ${entry.ja}`}
                            onClick={() => setLookupTarget({ text: entry.ja, language: 'ja', reading: entry.reading })}
                          >
                            <BookOpen aria-hidden="true" />查词
                          </button>
                          {canSaveCard && (
                            <button
                              type="button"
                              className={inLibrary || saved ? 'brief-save-btn saved' : 'brief-save-btn'}
                              disabled={saving || inLibrary}
                              onClick={() => void handleSaveCard(entry.ja)}
                            >
                              {inLibrary || saved ? <Check aria-hidden="true" /> : <Plus aria-hidden="true" />}
                              {saving ? '…' : inLibrary ? '已在词库' : saved ? '已入列' : '制卡'}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {activeBrief.watchNext.length > 0 && (
              <section className="surface brief-watch-section" aria-label="接下来值得关注">
                <div className="brief-section-heading">
                  <h3>接下来值得关注</h3>
                  <span>What to Watch Next</span>
                </div>
                <ul className="brief-watch-list">
                  {activeBrief.watchNext.map((item, idx) => (
                    <li key={idx}>
                      {displayMode !== 'en' && <p>{item.zh}</p>}
                      {displayMode !== 'zh' && <p className="brief-en-text">{item.en}</p>}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
      </div>

      <BriefSelectionLookup
        target={lookupTarget}
        audioState={audio.state}
        inLibrary={Boolean(lookupTarget && libraryPhrases.has(lookupTarget.text))}
        isQueued={Boolean(lookupTarget && savedPhrases.has(lookupTarget.text))}
        isSaving={Boolean(lookupTarget && savingPhrase === lookupTarget.text)}
        canSaveCard={canSaveCard}
        onPlay={audio.playClip}
        onSaveCard={(phrase) => void handleSaveCard(phrase)}
        onClose={() => setLookupTarget(null)}
      />
    </ProductShell>
  );
}
