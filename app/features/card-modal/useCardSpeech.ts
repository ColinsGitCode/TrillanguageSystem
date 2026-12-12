import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ApiError } from '../../lib/api/client';
import { claimExclusiveAudio, releaseExclusiveAudio, useExclusiveAudio } from '../../lib/audio/exclusive-audio';
import { selectionTtsApi, type SelectionTtsLanguage, type SelectionTtsSpeed } from '../../lib/selection-tts/selection-tts';

type Speech = {
  state: 'idle' | 'loading' | 'playing' | 'ready' | 'error';
  language?: SelectionTtsLanguage;
  message?: string;
  busy?: boolean;
};

function errorMessage(error: unknown) {
  if (error instanceof ApiError) {
    const payload = error.payload as { code?: string } | null;
    if (payload?.code === 'SELECTION_TTS_BUSY') return '发音服务正忙，请稍后重试';
    if (payload?.code === 'SELECTION_TTS_TIMEOUT') return '发音生成超时，请重试';
    if (payload?.code === 'SELECTION_TTS_TEXT_TOO_LONG') return '选区过长，请缩短后重试';
  }
  return '发音生成失败，请重试';
}

export function useCardSpeech() {
  const config = useQuery({
    queryKey: ['selection-tts', 'config'],
    queryFn: selectionTtsApi.config,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const { playUrl, stop } = useExclusiveAudio();
  const [speech, setSpeech] = useState<Speech>({ state: 'idle' });
  const cancelRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelRef.current?.(), []);

  function stopSpeech() {
    stop();
    cancelRef.current?.();
  }

  async function speak(text: string, language: SelectionTtsLanguage, speed: SelectionTtsSpeed = 1) {
    stopSpeech();
    const controller = new AbortController();
    const pending = Symbol('synthesis');
    let url: string | undefined;
    const timer = window.setTimeout(() => {
      if (cancelRef.current === cancel) setSpeech({ state: 'loading', language, busy: true });
    }, 600);

    function finish(next: Speech) {
      if (cancelRef.current !== cancel) return;
      cancelRef.current = null;
      window.clearTimeout(timer);
      releaseExclusiveAudio(pending);
      if (url) URL.revokeObjectURL(url);
      setSpeech(next);
    }
    function cancel() {
      controller.abort();
      finish({ state: url ? 'ready' : 'idle' });
    }
    const failed = () => finish({ state: 'error', message: '音频播放失败，请重试' });

    // Reserve playback on the click, not when the provider happens to answer.
    cancelRef.current = cancel;
    claimExclusiveAudio(pending, cancel);
    setSpeech({ state: 'loading', language });
    try {
      const result = await selectionTtsApi.synthesize({ text, language, speed }, controller.signal);
      if (cancelRef.current !== cancel) return;
      url = URL.createObjectURL(result.blob);
      // playUrl takes ownership synchronously before its first await.
      releaseExclusiveAudio(pending);
      await playUrl(url, {
        onStop: cancel,
        onEnded: () => finish({ state: 'ready' }),
        onError: failed,
      });
      if (cancelRef.current !== cancel) return;
      window.clearTimeout(timer);
      const message = result.contended || result.queueWaitMs > 600 ? '发音服务刚才较忙，已生成' : '';
      setSpeech({ state: 'playing', language, message });
    } catch (error) {
      if (url) failed();
      else finish({ state: 'error', message: errorMessage(error) });
    }
  }

  return { config, ...speech, speak, stopSpeech, reset: () => setSpeech({ state: 'idle' }) };
}
