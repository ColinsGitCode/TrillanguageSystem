import { useCallback, useEffect, useRef, useState } from 'react';
import { claimExclusiveAudio, releaseExclusiveAudio, useExclusiveAudio } from '../../lib/audio/exclusive-audio';
import type { LessonSource } from '../../lib/cards/types';
import { useExampleAudioPrefetch } from './useExampleAudioPrefetch';

type Options = {
  identity: string;
  audioUrl: (source: string) => string | undefined;
  scrollRoot: HTMLElement | null;
  lesson: LessonSource | null;
  showToast: (message: string) => void;
};

const pauseMs = 1800;

export function useCardAudio({ identity, audioUrl, scrollRoot, lesson, showToast }: Options) {
  const { stop, playUrl } = useExclusiveAudio();
  const { prefetchedAudioRef, prefetchExampleAudio } = useExampleAudioPrefetch(identity, audioUrl);
  const [shadowLoop, setShadowLoop] = useState(false);
  const looping = useRef(false);
  const pauseOwner = useRef(Symbol('shadow-pause'));
  const pause = useRef<{ timer: number; button: HTMLButtonElement } | null>(null);

  const cancelPause = useCallback(() => {
    if (!pause.current) return;
    window.clearTimeout(pause.current.timer);
    pause.current.button.classList.remove('is-waiting');
    pause.current = null;
    releaseExclusiveAudio(pauseOwner.current);
  }, []);

  const stopPlayback = useCallback(() => {
    cancelPause();
    stop();
  }, [cancelPause, stop]);

  useEffect(() => stopPlayback, [identity, stopPlayback]);

  function toggleShadowLoop() {
    const next = !looping.current;
    looping.current = next;
    setShadowLoop(next);
    if (!next) cancelPause();
    showToast(next ? '已开启单句跟读循环（播完停顿 1.8 秒自动重播）' : '已关闭单句跟读循环');
  }

  function playAudioButton(button: HTMLButtonElement) {
    const source = button.dataset.src;
    if (!source) return;
    const wasActive = button.classList.contains('is-playing') || button.classList.contains('is-waiting');
    stopPlayback();
    if (wasActive) return;
    const url = audioUrl(source);
    if (!url) return;
    const lead = Boolean(lesson && button.closest('.lesson-card-lead:not(.is-related)'));
    const reset = () => button.classList.remove('is-playing', 'is-waiting');

    const start = () => {
      if (!button.isConnected) return;
      button.classList.add('is-playing');
      void playUrl(prefetchedAudioRef.current.get(url) || url, {
        onStop: reset,
        onError: reset,
        onEnded: () => {
          reset();
          if (!lead || !looping.current || !button.isConnected) return;
          // A different player taking over during the pause must also cancel the replay.
          claimExclusiveAudio(pauseOwner.current, cancelPause);
          button.classList.add('is-waiting');
          pause.current = { button, timer: window.setTimeout(() => {
            cancelPause();
            if (looping.current) start();
          }, pauseMs) };
        },
      }).catch(() => { /* The player already cleared the failed or interrupted button. */ });
    };
    start();
  }

  function playLead(key?: string) {
    if (!key) return;
    const button = scrollRoot?.querySelector<HTMLButtonElement>(
      '.lesson-card-lead:not(.is-related) .audio-btn[data-src="' + CSS.escape(key) + '"]'
    );
    if (button) playAudioButton(button);
  }

  const shortcuts = lesson ? {
    playNormal: () => playLead(lesson.lead?.normal),
    playSlow: () => playLead(lesson.lead?.slow),
    playEnglish: () => playLead(lesson.lead?.enAudio),
    toggleShadowLoop,
  } : {
    playNormal: () => scrollRoot?.querySelector<HTMLButtonElement>('.card-summary-voice.lang-ja, h2[data-section-lang="ja"] + ul .audio-btn, .audio-btn')?.click(),
    playEnglish: () => scrollRoot?.querySelector<HTMLButtonElement>('.card-summary-voice.lang-en, h2[data-section-lang="en"] + ul .audio-btn')?.click(),
  };

  return { stopPlayback, toggleShadowLoop, shadowLoop, playAudioButton, prefetchExampleAudio, shortcuts };
}
