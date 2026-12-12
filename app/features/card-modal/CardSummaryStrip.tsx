import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { LoaderCircle, Play, Square } from 'lucide-react';
import { useCardSpeech } from './useCardSpeech';
import { workspaceRuntimeApi } from '../../lib/runtime/workspace';
import { selectionTtsApi, type SelectionTtsLanguage } from '../../lib/selection-tts/selection-tts';
import { readingFromTokens } from '../../lib/cards/card-layout.mjs';
import type { TrilingualSummary } from '../../lib/cards/card-layout.mjs';
import { useCardPronunciation } from './useCardPronunciation';

/**
 * The three ways to say the card's phrase, side by side above the body. The
 * phrase itself had no audio before (only example sentences did), so English
 * and Japanese are voiced on demand by the selection read-aloud service, which
 * writes nothing. Chinese has no speech service in this project.
 */
export function CardSummaryStrip({ summary, generationId, showReadings = true }: { summary: TrilingualSummary; generationId: number | null; showReadings?: boolean }) {
  const { config, state: playback, language, speak, stopSpeech, message } = useCardSpeech();
  const pronunciationQuery = useCardPronunciation(summary.jaRubyReading ? null : generationId);
  const jaReading = summary.jaRubyReading || (pronunciationQuery.data
    ? readingFromTokens(pronunciationQuery.data.plainText, pronunciationQuery.data.tokens, summary.ja)
    : null);
  const ownerQuery = useQuery({
    queryKey: ['runtime'],
    queryFn: workspaceRuntimeApi.get,
    staleTime: 60_000,
    select: (data) => data.workspace.mode === 'owner',
  });
  const voices = config.data?.enabled ? config.data.languages : [];
  const voiceKey = voices.join(',');
  const warmUp = ownerQuery.data === true;

  // A first synthesis takes 1-3 s on the server (English longer than
  // Japanese); a cached one about 0.1 s. Warm both phrases shortly after the
  // card opens, Japanese first, so the click is usually a cache hit. The delay
  // skips cards that are only flipped past. Only the owner workspace warms up:
  // a sandbox counts every synthesis against its quota, so merely opening a
  // card there must not spend it.
  useEffect(() => {
    if (!voiceKey || !warmUp) return undefined;
    const items = [
      { text: summary.ja, language: 'ja' as const, speed: 1 as const },
      { text: summary.en, language: 'en' as const, speed: 1 as const },
    ].filter((item) => voiceKey.split(',').includes(item.language) && item.text);
    if (!items.length) return undefined;
    const timer = window.setTimeout(() => { void selectionTtsApi.prewarm(items); }, 600);
    return () => window.clearTimeout(timer);
  }, [summary.ja, summary.en, voiceKey, warmUp]);

  const voiceButton = (lang: SelectionTtsLanguage, text: string, name: string) => {
    if (!voices.includes(lang)) return null;
    const state = language === lang ? playback : null;
    return (
      <button
        type="button"
        className={`card-summary-voice lang-${lang}`}
        aria-label={state === 'playing' ? `停止播放${name}` : `播放${name}`}
        aria-busy={state === 'loading'}
        onClick={() => state ? stopSpeech() : void speak(text, lang)}
      >
        {state === 'loading' ? <LoaderCircle aria-hidden="true" className="is-spinning" />
          : state === 'playing' ? <Square aria-hidden="true" /> : <Play aria-hidden="true" />}
      </button>
    );
  };

  return (
    <section className="card-summary" aria-label="三种说法" data-testid="card-summary">
      <div className="card-summary-cell lang-en">
        <header><span>英文</span>{voiceButton('en', summary.en, '英文说法')}</header>
        <p lang="en">{summary.en}</p>
      </div>
      <div className="card-summary-cell lang-ja">
        <header><span>日本語</span>{voiceButton('ja', summary.ja, '日语说法')}</header>
        <p lang="ja">
          {showReadings && jaReading && <small data-testid="card-summary-reading">{jaReading}</small>}
          {summary.ja}
        </p>
      </div>
      <div className="card-summary-cell lang-zh">
        <header><span>中文</span>{summary.register && <em>{summary.register}</em>}</header>
        <p lang="zh-CN">{summary.zh}</p>
      </div>
      {playback === 'error' && <p className="card-summary-error" role="alert">{message}</p>}
    </section>
  );
}
