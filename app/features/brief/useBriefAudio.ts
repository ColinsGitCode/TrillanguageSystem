import { useCallback, useEffect, useRef, useState } from 'react';
import { claimExclusiveAudio, releaseExclusiveAudio } from '../../lib/audio/exclusive-audio';
import {
  selectionCodePointLength,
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

// Selection TTS refuses longer text (SELECTION_TTS_MAX_CHARS, default 300).
export const BRIEF_TTS_MAX_CHARS = 300;
const TOO_LONG_MESSAGE = '这句太长，暂不支持朗读';

export function briefTrackPlayable(text: string) {
  const length = selectionCodePointLength(text.trim());
  return length > 0 && length <= BRIEF_TTS_MAX_CHARS;
}

const INITIAL_STATE: BriefAudioState = {
  activeId: null,
  phase: 'idle',
  sequenceMode: 'none',
  sequenceIndex: 0,
  sequenceTotal: 0,
  error: '',
};

// 50 ms of 8 kHz silence. Playing it on the tap itself lets mobile Safari play the same
// element again after the synthesis request finishes, outside the tap.
function createSilentWavUrl() {
  const samples = 400;
  const buffer = new ArrayBuffer(44 + samples);
  const view = new DataView(buffer);
  const writeText = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeText(0, 'RIFF');
  view.setUint32(4, 36 + samples, true);
  writeText(8, 'WAVE');
  writeText(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 8000, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  writeText(36, 'data');
  view.setUint32(40, samples, true);
  for (let i = 0; i < samples; i += 1) view.setUint8(44 + i, 128);
  return URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
}

function isAbort(error: unknown) {
  return error instanceof DOMException && error.name === 'AbortError';
}

export function useBriefAudio() {
  const [state, setState] = useState<BriefAudioState>(INITIAL_STATE);
  const ownerRef = useRef(Symbol('brief-audio'));
  const elementRef = useRef<HTMLAudioElement | null>(null);
  const silentUrlRef = useRef<string | null>(null);
  const primedRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<number | null>(null);
  const blobUrlRef = useRef<string | null>(null);
  const runTokenRef = useRef(0);

  const ensureElement = useCallback(() => {
    if (!elementRef.current) {
      const element = new Audio();
      element.preload = 'auto';
      elementRef.current = element;
    }
    return elementRef.current;
  }, []);

  // Must run synchronously inside the click handler, before any await.
  const primeForGesture = useCallback(() => {
    const element = ensureElement();
    if (primedRef.current) return;
    primedRef.current = true;
    if (!silentUrlRef.current) silentUrlRef.current = createSilentWavUrl();
    const silentUrl = silentUrlRef.current;
    element.muted = true;
    element.src = silentUrl;
    void element.play().then(
      () => { if (element.src === silentUrl) element.pause(); },
      () => undefined
    );
  }, [ensureElement]);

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
    const element = elementRef.current;
    if (element) {
      element.onended = null;
      element.onerror = null;
      element.onloadedmetadata = null;
      element.pause();
    }
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
    releaseExclusiveAudio(ownerRef.current);
  }, []);

  const stop = useCallback(() => {
    cleanupPlayback();
    setState(INITIAL_STATE);
  }, [cleanupPlayback]);

  useEffect(() => () => {
    cleanupPlayback();
    const element = elementRef.current;
    if (element) {
      element.removeAttribute('src');
      element.load();
    }
    elementRef.current = null;
    if (silentUrlRef.current) URL.revokeObjectURL(silentUrlRef.current);
    silentUrlRef.current = null;
  }, [cleanupPlayback]);

  // Another player on the page (or a card) taking over stops this one.
  const claim = useCallback(() => {
    claimExclusiveAudio(ownerRef.current, stop);
  }, [stop]);

  const playOneInternal = useCallback(async (
    track: BriefAudioTrack,
    token: number,
    meta: { sequenceMode: BriefAudioState['sequenceMode']; index: number; total: number }
  ): Promise<number | null> => {
    if (!briefTrackPlayable(track.text)) throw new Error(TOO_LONG_MESSAGE);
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
    const audio = ensureElement();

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
      audio.muted = false;
      audio.src = url;
      audio.play().catch(reject);
    });
  }, [ensureElement]);

  const playClip = useCallback((track: BriefAudioTrack) => {
    if (state.activeId === track.id && state.sequenceMode === 'none' && state.phase !== 'idle') {
      stop();
      return;
    }
    cleanupPlayback();
    if (!briefTrackPlayable(track.text)) {
      setState({ ...INITIAL_STATE, error: TOO_LONG_MESSAGE });
      return;
    }
    primeForGesture();
    claim();
    const token = runTokenRef.current;
    void playOneInternal(track, token, { sequenceMode: 'none', index: 0, total: 1 })
      .then((done) => {
        if (done !== null && runTokenRef.current === token) {
          releaseExclusiveAudio(ownerRef.current);
          setState(INITIAL_STATE);
        }
      })
      .catch((error: unknown) => {
        if (runTokenRef.current !== token || isAbort(error)) return;
        releaseExclusiveAudio(ownerRef.current);
        const message = error instanceof Error ? error.message : '朗读暂不可用';
        setState({ ...INITIAL_STATE, error: message });
      });
  }, [claim, cleanupPlayback, playOneInternal, primeForGesture, state.activeId, state.phase, state.sequenceMode, stop]);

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
    const playable = tracks.filter((track) => briefTrackPlayable(track.text));
    let skipped = tracks.length - playable.length;
    if (!playable.length) {
      setState({ ...INITIAL_STATE, error: '这一期的句子都太长，暂不支持连播' });
      return;
    }
    primeForGesture();
    claim();
    const token = runTokenRef.current;

    const run = async () => {
      for (let i = 0; i < playable.length; i += 1) {
        if (runTokenRef.current !== token) return;
        let durationSec: number | null;
        try {
          durationSec = await playOneInternal(playable[i], token, {
            sequenceMode: mode,
            index: i + 1,
            total: playable.length,
          });
        } catch (error) {
          if (runTokenRef.current !== token || isAbort(error)) return;
          // One sentence that cannot be voiced must not end the whole run.
          skipped += 1;
          continue;
        }
        if (durationSec === null || runTokenRef.current !== token) return;
        if (mode === 'ja-shadow') {
          const pauseMs = Math.round(Math.min(8000, Math.max(2200, durationSec * 1150)));
          setState({
            activeId: playable[i].id,
            phase: 'pausing',
            sequenceMode: mode,
            sequenceIndex: i + 1,
            sequenceTotal: playable.length,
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
      if (runTokenRef.current !== token) return;
      releaseExclusiveAudio(ownerRef.current);
      setState({ ...INITIAL_STATE, error: skipped ? `有 ${skipped} 句无法朗读，已跳过` : '' });
    };

    void run().catch((error: unknown) => {
      if (runTokenRef.current !== token) return;
      releaseExclusiveAudio(ownerRef.current);
      const message = error instanceof Error ? error.message : '连播暂不可用';
      setState({ ...INITIAL_STATE, error: message });
    });
  }, [claim, cleanupPlayback, playOneInternal, primeForGesture, state.phase, state.sequenceMode, stop]);

  const prewarm = useCallback((tracks: BriefAudioTrack[]) => {
    const playable = tracks.filter((track) => briefTrackPlayable(track.text));
    if (!playable.length) return;
    void selectionTtsApi.prewarm(
      playable.slice(0, 4).map((t) => ({ text: t.text, language: t.language, speed: t.speed }))
    );
  }, []);

  return { state, playClip, playSequence, prewarm, stop };
}
