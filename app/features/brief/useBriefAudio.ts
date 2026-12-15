import { useCallback, useEffect, useRef, useState } from 'react';
import {
  selectionTtsApi,
  type SelectionTtsLanguage,
  type SelectionTtsSpeed,
} from '../../lib/selection-tts/selection-tts';

export type BriefAudioTrack = {
  id: string;
  label: string;
  text: string;
  language: SelectionTtsLanguage;
  speed: SelectionTtsSpeed;
};

export type BriefAudioState = {
  activeId: string | null;
  phase: 'idle' | 'loading' | 'playing' | 'pausing';
  sequenceMode: 'none' | 'ja-normal' | 'ja-slow' | 'ja-shadow' | 'en';
  sequenceIndex: number;
  sequenceTotal: number;
  error: string;
};

const INITIAL_STATE: BriefAudioState = {
  activeId: null,
  phase: 'idle',
  sequenceMode: 'none',
  sequenceIndex: 0,
  sequenceTotal: 0,
  error: '',
};

export function useBriefAudio() {
  const [state, setState] = useState<BriefAudioState>(INITIAL_STATE);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<number | null>(null);
  const blobUrlRef = useRef<string | null>(null);
  const runTokenRef = useRef(0);

  const cleanupPlayback = useCallback(() => {
    runTokenRef.current += 1;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = '';
      audioRef.current = null;
    }
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    cleanupPlayback();
    setState(INITIAL_STATE);
  }, [cleanupPlayback]);

  useEffect(() => cleanupPlayback, [cleanupPlayback]);

  const playOneInternal = useCallback(async (
    track: BriefAudioTrack,
    token: number,
    meta: { sequenceMode: BriefAudioState['sequenceMode']; index: number; total: number }
  ): Promise<number | null> => {
    const controller = new AbortController();
    abortRef.current = controller;
    setState({
      activeId: track.id,
      phase: 'loading',
      sequenceMode: meta.sequenceMode,
      sequenceIndex: meta.index,
      sequenceTotal: meta.total,
      error: '',
    });
    const result = await selectionTtsApi.synthesize(
      { text: track.text, language: track.language, speed: track.speed },
      controller.signal
    );
    if (runTokenRef.current !== token) return null;
    if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
    const url = URL.createObjectURL(result.blob);
    blobUrlRef.current = url;
    const audio = new Audio(url);
    audioRef.current = audio;

    return new Promise<number | null>((resolve, reject) => {
      let durationSec = 2.4;
      audio.onloadedmetadata = () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          durationSec = audio.duration;
        }
      };
      audio.onended = () => {
        if (runTokenRef.current !== token) resolve(null);
        else resolve(durationSec);
      };
      audio.onerror = () => reject(new Error('音频播放失败'));
      setState({
        activeId: track.id,
        phase: 'playing',
        sequenceMode: meta.sequenceMode,
        sequenceIndex: meta.index,
        sequenceTotal: meta.total,
        error: '',
      });
      audio.play().catch(reject);
    });
  }, []);

  const playClip = useCallback((track: BriefAudioTrack) => {
    if (state.activeId === track.id && state.sequenceMode === 'none' && state.phase !== 'idle') {
      stop();
      return;
    }
    cleanupPlayback();
    const token = runTokenRef.current;
    void playOneInternal(track, token, { sequenceMode: 'none', index: 0, total: 1 })
      .then((done) => {
        if (done !== null && runTokenRef.current === token) setState(INITIAL_STATE);
      })
      .catch((error: unknown) => {
        if (runTokenRef.current !== token) return;
        const message = error instanceof Error ? error.message : '朗读暂不可用';
        setState({ ...INITIAL_STATE, error: message });
      });
  }, [cleanupPlayback, playOneInternal, state.activeId, state.phase, state.sequenceMode, stop]);

  const playSequence = useCallback((
    tracks: BriefAudioTrack[],
    mode: Exclude<BriefAudioState['sequenceMode'], 'none'>
  ) => {
    if (!tracks.length) return;
    if (state.sequenceMode === mode && state.phase !== 'idle') {
      stop();
      return;
    }
    cleanupPlayback();
    const token = runTokenRef.current;

    const run = async () => {
      for (let i = 0; i < tracks.length; i += 1) {
        if (runTokenRef.current !== token) return;
        const durationSec = await playOneInternal(tracks[i], token, {
          sequenceMode: mode,
          index: i + 1,
          total: tracks.length,
        });
        if (durationSec === null || runTokenRef.current !== token) return;
        if (mode === 'ja-shadow') {
          const pauseMs = Math.round(Math.min(8000, Math.max(2200, durationSec * 1150)));
          setState({
            activeId: tracks[i].id,
            phase: 'pausing',
            sequenceMode: mode,
            sequenceIndex: i + 1,
            sequenceTotal: tracks.length,
            error: '',
          });
          await new Promise<void>((resolve) => {
            timerRef.current = window.setTimeout(() => {
              timerRef.current = null;
              resolve();
            }, pauseMs);
          });
        }
      }
      if (runTokenRef.current === token) setState(INITIAL_STATE);
    };

    void run().catch((error: unknown) => {
      if (runTokenRef.current !== token) return;
      const message = error instanceof Error ? error.message : '连播暂不可用';
      setState({ ...INITIAL_STATE, error: message });
    });
  }, [cleanupPlayback, playOneInternal, state.phase, state.sequenceMode, stop]);

  const prewarm = useCallback((tracks: BriefAudioTrack[]) => {
    if (!tracks.length) return;
    void selectionTtsApi.prewarm(
      tracks.slice(0, 4).map((t) => ({ text: t.text, language: t.language, speed: t.speed }))
    );
  }, []);

  return { state, playClip, playSequence, prewarm, stop };
}
