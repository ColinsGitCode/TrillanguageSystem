import { Check, ExternalLink, Plus, Square, Volume2 } from 'lucide-react';
import type { BriefAudioState, BriefAudioTrack } from './useBriefAudio';
import type { BriefDisplayMode, BriefRubyPart, BriefStory } from './types';

function renderRuby(parts: BriefRubyPart[]) {
  return parts.map((part, index) => (
    typeof part === 'string'
      ? <span key={index}>{part}</span>
      : <ruby key={index}>{part.base}<rt>{part.reading}</rt></ruby>
  ));
}

export interface BriefStoryCardProps {
  story: BriefStory;
  displayMode: BriefDisplayMode;
  showReading: boolean;
  audioState: BriefAudioState;
  libraryPhrases: Set<string>;
  savedPhrases: Set<string>;
  savingPhrase: string | null;
  canSaveCard: boolean;
  onPlay: (track: BriefAudioTrack) => void;
  onSaveCard: (phrase: string) => void;
}

export function BriefStoryCard({
  story,
  displayMode,
  showReading,
  audioState,
  libraryPhrases,
  savedPhrases,
  savingPhrase,
  canSaveCard,
  onPlay,
  onSaveCard,
}: BriefStoryCardProps) {
  const showZh = displayMode !== 'en';
  const showEn = displayMode !== 'zh';
  const normalId = `story-${story.id}-ja-normal`;
  const slowId = `story-${story.id}-ja-slow`;
  const enId = `story-${story.id}-en`;
  const isPlaying = (id: string) => audioState.activeId === id && audioState.phase !== 'idle';
  const inLibrary = libraryPhrases.has(story.nhkQuote.ja);
  const quoteSaved = savedPhrases.has(story.nhkQuote.ja);
  const quoteSaving = savingPhrase === story.nhkQuote.ja;

  return (
    <article className="surface brief-story-card" data-testid={`brief-story-${story.id}`}>
      <header className="brief-story-head">
        <span className="brief-story-index">{story.id}</span>
        <span className="brief-story-category">{story.category}</span>
        <div className="brief-story-sources">
          {story.sources.map((src) => (
            <a
              key={`${src.outlet}-${src.url}`}
              className={`brief-source-pill is-${src.outlet.toLowerCase().replace(/[^a-z0-9]/g, '')}`}
              href={src.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              {src.outlet}
              <ExternalLink aria-hidden="true" />
            </a>
          ))}
        </div>
      </header>

      <div className="brief-story-titles">
        {showZh && <h3>{story.headlineZh}</h3>}
        {showEn && <p className="brief-story-headline-en">{story.headlineEn}</p>}
      </div>

      <div className="brief-story-body">
        {showZh && <p className="brief-summary-zh">{story.summaryZh}</p>}
        {showEn && <p className="brief-summary-en">{story.summaryEn}</p>}
        {story.bbcAngle && (
          <div className="brief-bbc-callout">
            <strong>BBC 国际视角</strong>
            <p>{story.bbcAngle}</p>
          </div>
        )}
      </div>

      <div className="brief-quote-box">
        <div className="brief-quote-meta">
          <span className="brief-quote-badge">NHK 原文句</span>
          <div className="brief-quote-actions">
            <button
              type="button"
              className={isPlaying(normalId) ? 'brief-audio-btn active' : 'brief-audio-btn'}
              onClick={() => onPlay({
                id: normalId,
                label: `${story.id} 日语正常`,
                text: story.nhkQuote.ja,
                language: 'ja',
                speed: 1,
              })}
            >
              {isPlaying(normalId) ? <Square aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
              正常
            </button>
            <button
              type="button"
              className={isPlaying(slowId) ? 'brief-audio-btn active' : 'brief-audio-btn'}
              onClick={() => onPlay({
                id: slowId,
                label: `${story.id} 日语慢速`,
                text: story.nhkQuote.ja,
                language: 'ja',
                speed: 0.8,
              })}
            >
              {isPlaying(slowId) ? <Square aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
              慢速
            </button>
            <button
              type="button"
              className={isPlaying(enId) ? 'brief-audio-btn active' : 'brief-audio-btn'}
              onClick={() => onPlay({
                id: enId,
                label: `${story.id} 英文`,
                text: story.headlineEn,
                language: 'en',
                speed: 1,
              })}
            >
              {isPlaying(enId) ? <Square aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
              英语
            </button>
            {canSaveCard && (
              <button
                type="button"
                className={inLibrary || quoteSaved ? 'brief-save-btn saved' : 'brief-save-btn'}
                disabled={quoteSaving || inLibrary}
                onClick={() => onSaveCard(story.nhkQuote.ja)}
              >
                {inLibrary || quoteSaved ? <Check aria-hidden="true" /> : <Plus aria-hidden="true" />}
                {quoteSaving ? '入卡中…' : inLibrary ? '已在词库' : quoteSaved ? '已入队列' : '制卡'}
              </button>
            )}
          </div>
        </div>
        <p className="brief-quote-ja" lang="ja">
          {showReading && story.nhkQuote.ruby ? renderRuby(story.nhkQuote.ruby) : story.nhkQuote.ja}
        </p>
        {showReading && !story.nhkQuote.ruby && (
          <p className="brief-quote-reading" lang="ja">{story.nhkQuote.reading}</p>
        )}
        <p className="brief-quote-zh">{story.nhkQuote.zh}</p>
      </div>
    </article>
  );
}
