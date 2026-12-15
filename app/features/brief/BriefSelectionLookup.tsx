import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, Check, Plus, Square, Volume2, X } from 'lucide-react';
import { briefApi } from './brief-api';
import type { BriefAudioState, BriefAudioTrack } from './useBriefAudio';

export type BriefLookupTarget = {
  text: string;
  language: 'en' | 'ja';
  reading?: string;
};

export interface BriefSelectionLookupProps {
  target: BriefLookupTarget | null;
  audioState: BriefAudioState;
  inLibrary: boolean;
  isQueued: boolean;
  isSaving: boolean;
  canSaveCard: boolean;
  onPlay: (track: BriefAudioTrack) => void;
  onSaveCard: (phrase: string) => void;
  onClose: () => void;
}

const SOURCE_LABELS: Record<string, string> = {
  manual: '人工词条',
  'llm-confirmed': '已确认释义',
  'history-card': '历史卡片',
  dictionary: '本地词典',
  imported: '导入词典',
  textbook: '教材词条',
};

export function BriefSelectionLookup({
  target,
  audioState,
  inLibrary,
  isQueued,
  isSaving,
  canSaveCard,
  onPlay,
  onSaveCard,
  onClose,
}: BriefSelectionLookupProps) {
  const lookupQuery = useQuery({
    queryKey: ['brief', 'glossary-lookup', target?.language, target?.text, target?.reading || ''],
    queryFn: () => briefApi.lookupGlossary(target!.text, target!.language, target!.reading),
    enabled: Boolean(target?.text),
    retry: false,
  });

  useEffect(() => {
    if (!target) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [target, onClose]);

  if (!target) return null;

  const lookup = lookupQuery.data?.lookup;
  const primary = lookup?.gloss || null;
  const alternatives = (lookup?.alternatives || []).slice(0, 2);
  const clipId = `lookup-${target.language}-${target.text}`;
  const playing = audioState.activeId === clipId && audioState.phase !== 'idle';

  return (
    <aside
      className="surface brief-lookup-dock"
      role="region"
      aria-label="本地词典查词"
      data-testid="brief-selection-lookup"
    >
      <div className="brief-lookup-head">
        <div className="brief-lookup-term">
          <BookOpen aria-hidden="true" />
          <strong lang={target.language}>{target.text}</strong>
          {(primary?.reading || target.reading) && (
            <small lang="ja">{primary?.reading || target.reading}</small>
          )}
          {primary?.partOfSpeech && <span className="brief-lookup-pos">{primary.partOfSpeech}</span>}
        </div>
        <button
          type="button"
          className="brief-lookup-close"
          aria-label="关闭查词面板"
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </button>
      </div>

      <div className="brief-lookup-body">
        {lookupQuery.isLoading ? (
          <p className="brief-lookup-status">正在查询本地词典…</p>
        ) : lookupQuery.isError ? (
          <p className="brief-lookup-status">本地词典暂不可用，可直接朗读或生成三语学习卡。</p>
        ) : primary ? (
          <>
            <p className="brief-lookup-gloss">
              <span>{primary.zhGloss}</span>
              <small>{SOURCE_LABELS[primary.sourceKind] || '本地释义'}</small>
            </p>
            {alternatives.length > 0 && (
              <p className="brief-lookup-alts">
                其他义项：{alternatives.map((alt) => alt.zhGloss).join('；')}
              </p>
            )}
          </>
        ) : (
          <p className="brief-lookup-status">本地词典暂未收录该词条，可直接点「制卡」由 AI 生成三语详解。</p>
        )}
      </div>

      <div className="brief-lookup-actions">
        <button
          type="button"
          className={playing ? 'brief-audio-btn active' : 'brief-audio-btn'}
          onClick={() => onPlay({
            id: clipId,
            label: target.text,
            text: target.text,
            language: target.language,
            speed: 1,
          })}
        >
          {playing ? <Square aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
          {target.language === 'ja' ? '朗读日语' : '朗读英语'}
        </button>
        {canSaveCard && (
          <button
            type="button"
            className={inLibrary || isQueued ? 'brief-save-btn saved' : 'brief-save-btn'}
            disabled={isSaving || inLibrary}
            onClick={() => onSaveCard(target.text)}
          >
            {inLibrary || isQueued ? <Check aria-hidden="true" /> : <Plus aria-hidden="true" />}
            {isSaving ? '入卡中…' : inLibrary ? '已在词库' : isQueued ? '已入队列' : '制卡'}
          </button>
        )}
      </div>
    </aside>
  );
}
