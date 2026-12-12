import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CircleAlert, LoaderCircle, RotateCcw, Square, Volume2 } from 'lucide-react';
import { inferSelectionTtsLanguage, type SelectionTtsLanguage, type SelectionTtsSpeed } from '../../lib/selection-tts/selection-tts';
import { useCardSpeech } from './useCardSpeech';

type Props = {
  phrase: string;
  languageHint?: SelectionTtsLanguage | null;
  feedbackHost: HTMLElement | null;
};

export function SelectionTtsControls({ occurrence, ...props }: Props & { occurrence: number }) {
  const [speed, setSpeed] = useState<SelectionTtsSpeed>(1);
  // Speed is a preference. Language confirmation and playback belong to just one capture.
  return <SelectionVoice key={occurrence} {...props} speed={speed} setSpeed={setSpeed} />;
}

function SelectionVoice({ phrase, languageHint, feedbackHost, speed, setSpeed }: Props & {
  speed: SelectionTtsSpeed;
  setSpeed: (speed: SelectionTtsSpeed) => void;
}) {
  const { config, state, message, busy, speak, stopSpeech, reset } = useCardSpeech();
  const mainButtonRef = useRef<HTMLButtonElement | null>(null);
  const firstLanguageButtonRef = useRef<HTMLButtonElement | null>(null);
  const [language, setLanguage] = useState<SelectionTtsLanguage | null>(null);
  const [confirmLanguage, setConfirmLanguage] = useState(false);

  useEffect(() => {
    if (state === 'error') mainButtonRef.current?.focus({ preventScroll: true });
  }, [state]);
  useEffect(() => {
    if (!confirmLanguage) return;
    const frame = window.requestAnimationFrame(() => firstLanguageButtonRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [confirmLanguage]);

  if (config.isLoading) {
    return <span className="csa-tts csa-tts-placeholder" aria-hidden="true" />;
  }
  if (!config.data?.enabled) return null;

  const play = (confirmedLanguage?: SelectionTtsLanguage) => {
    const resolvedLanguage = confirmedLanguage || languageHint || language || inferSelectionTtsLanguage(phrase);
    if (!resolvedLanguage) {
      setConfirmLanguage(true);
      return;
    }
    setLanguage(resolvedLanguage);
    setConfirmLanguage(false);
    void speak(phrase, resolvedLanguage, speed);
  };

  const onMainAction = () => {
    if (state === 'playing') stopSpeech();
    else play();
  };

  const icon = state === 'loading'
    ? <LoaderCircle className="is-spinning" aria-hidden="true" />
    : state === 'playing'
      ? <Square aria-hidden="true" />
      : state === 'ready'
        ? <RotateCcw aria-hidden="true" />
        : state === 'error'
          ? <CircleAlert aria-hidden="true" />
          : <Volume2 aria-hidden="true" />;
  const actionLabel = state === 'playing'
    ? '停止朗读'
    : state === 'ready'
      ? '重播选区'
      : state === 'error'
        ? '重试朗读选区'
        : '朗读选区';

  return (
    <span className={`csa-tts is-${state}`}>
      <button
        ref={mainButtonRef}
        type="button"
        className="csa-icon-action csa-tts-action"
        aria-label={actionLabel}
        title={actionLabel}
        disabled={state === 'loading'}
        onClick={onMainAction}
      >
        {icon}<span>{state === 'playing' ? '停止' : state === 'loading' ? '加载中' : '播放'}</span>
      </button>
      <select
        aria-label="朗读速度"
        title="朗读速度"
        value={speed}
        disabled={state === 'loading' || state === 'playing'}
        onChange={(event) => {
          setSpeed(Number(event.target.value) as SelectionTtsSpeed);
          reset();
        }}
      >
        <option value="0.8">0.8×</option>
        <option value="1">1.0×</option>
        <option value="1.2">1.2×</option>
      </select>
      {feedbackHost && createPortal(<>
      {(state === 'loading' || state === 'error' || message) && (
        <span className={`csa-tts-status${state === 'error' ? ' is-error' : ''}`} role="status">
          {busy && state === 'loading' ? '发音服务正忙，正在排队…' : message}
        </span>
      )}
      {confirmLanguage && (
        <span
          className="csa-tts-language"
          role="dialog"
          aria-label="选择朗读语言"
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            setConfirmLanguage(false);
            window.requestAnimationFrame(() => mainButtonRef.current?.focus());
          }}
        >
          <strong>按哪种语言朗读？</strong>
          <button ref={firstLanguageButtonRef} type="button" onClick={() => play('en')}>English</button>
          <button type="button" onClick={() => play('ja')}>日本語</button>
          <button
            type="button"
            onClick={() => {
              setConfirmLanguage(false);
              window.requestAnimationFrame(() => mainButtonRef.current?.focus());
            }}
          >
            取消
          </button>
        </span>
      )}
      </>, feedbackHost)}
    </span>
  );
}
