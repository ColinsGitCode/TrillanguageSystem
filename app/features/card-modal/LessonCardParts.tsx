import { useEffect, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Bookmark, Play, Repeat } from 'lucide-react';
import type { LessonSource } from '../../lib/cards/types';

/** Lead and related examples share the same script, languages and audio controls. */
export function LessonCardLead({
  lead,
  onClick,
  label = '这一句',
  variant = 'lead',
  shadowLoop = false,
  onToggleShadowLoop,
}: {
  label?: string;
  lead: NonNullable<LessonSource['lead']>;
  onClick: (event: ReactMouseEvent<HTMLDivElement>) => void;
  variant?: 'lead' | 'related';
  shadowLoop?: boolean;
  onToggleShadowLoop?: () => void;
}) {
  return (
    <div className={`lesson-card-lead${variant === 'related' ? ' is-related' : ''}`} role="group" aria-label={label} onClick={onClick}>
      {variant === 'related' && <span className="lesson-related-badge" aria-hidden="true">{label}</span>}
      <div className="lesson-lang-row" data-lang="ja">
        <span className="lesson-lang-tag" aria-hidden="true">JA</span>
        <div className="lesson-lang-copy">
          <p className="lesson-lead-ja lesson-card-ja" lang="ja">{lead.ruby ? lead.ruby.map((part, i) =>
            typeof part === 'string' ? part : <ruby key={i}>{part.base}<rt>{part.reading}</rt></ruby>) : lead.ja}</p>
          {!lead.ruby && <p className="lesson-card-kana lesson-lead-kana lesson-card-ja" lang="ja">{lead.reading}</p>}
        </div>
        <div className="lesson-lead-audio">
          <button type="button" className="audio-btn is-ja" data-src={lead.normal} aria-label={label + '：正常朗读'}><Play aria-hidden="true" />正常</button>
          <button type="button" className="audio-btn is-ja" data-src={lead.slow} aria-label={label + '：慢速朗读'}><Play aria-hidden="true" />慢速</button>
          {variant === 'lead' && onToggleShadowLoop && (
            <button
              type="button"
              className="lesson-shadow-btn"
              aria-pressed={shadowLoop}
              aria-label={shadowLoop ? '关闭单句跟读循环' : '开启单句跟读循环'}
              title="跟读循环：播完停顿 1.8 秒后自动重播 (L)"
              onClick={(event) => { event.stopPropagation(); onToggleShadowLoop(); }}
            >
              <Repeat aria-hidden="true" />跟读
            </button>
          )}
        </div>
      </div>
      {lead.en && (
        <div className="lesson-lang-row lesson-english" data-lang="en">
          <span className="lesson-lang-tag" aria-hidden="true">EN</span>
          <div className="lesson-lang-copy">
            <p lang="en">{lead.en}</p>
          </div>
          <div className="lesson-lead-audio">
            <button type="button" className="audio-btn is-en" data-src={lead.enAudio} aria-label={label + '：英语朗读'}><Play aria-hidden="true" />英语</button>
          </div>
        </div>
      )}
      <div className="lesson-lang-row" data-lang="zh">
        <span className="lesson-lang-tag" aria-hidden="true">中</span>
        <div className="lesson-lang-copy">
          <p className="lesson-card-zh lesson-lead-zh" lang="zh">{lead.zh}</p>
        </div>
      </div>
    </div>
  );
}

/** Toggle the server-side "还想练" mark without leaving the card reader, syncing cache and parent lesson page. */
export function LessonMarkButton({
  buttonRef,
  slug,
  id,
  mark,
  onToast,
}: {
  buttonRef: React.Ref<HTMLButtonElement>;
  slug: string;
  id: string;
  mark: NonNullable<LessonSource['mark']>;
  onToast: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [token, setToken] = useState(mark.token);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setToken(mark.token);
  }, [mark.url, mark.token]);

  const marked = Boolean(token);

  async function toggle() {
    if (busy) return;
    setBusy(true);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 15000);
    try {
      const headers: Record<string, string> = { 'X-Nursery-Action': 'practice-mark' };
      if (token) headers['If-Match'] = `"${token}"`;
      const response = await fetch(mark.url, {
        method: token ? 'DELETE' : 'PUT',
        headers,
        credentials: 'same-origin',
        signal: controller.signal,
      });
      if (response.status === 412) {
        onToast('标记已在另一台设备更改，正在同步最新状态。');
        void queryClient.invalidateQueries({ queryKey: ['private-lesson-card', slug, id] });
        return;
      }
      if (!response.ok) throw new Error();
      const result = await response.json() as { success?: boolean; mark?: { token?: string } | null };
      if (!result?.success) throw new Error();
      const nextToken = result.mark?.token || '';
      setToken(nextToken);
      queryClient.setQueriesData<LessonSource | undefined>({ queryKey: ['private-lesson-card', slug, id] }, (current) => (
        current ? { ...current, mark: { url: mark.url, token: nextToken } } : current
      ));
      if (window.parent !== window) {
        window.parent.postMessage({ type: 'handbook:mark-changed', slug, id, token: nextToken }, window.location.origin);
      }
      onToast(nextToken ? '已加入「还想练」清单' : '已从「还想练」移除');
    } catch {
      onToast('没有收到保存确认，请刷新核对或重试。');
    } finally {
      window.clearTimeout(timer);
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      ref={buttonRef}
      className="lesson-mark-btn"
      aria-pressed={marked}
      aria-label={marked ? '已标记还想练，点击取消' : '标记为还想练'}
      disabled={busy}
      onClick={() => void toggle()}
    >
      <Bookmark aria-hidden="true" />
      {busy ? '保存中…' : marked ? '已标还想练' : '还想练'}
    </button>
  );
}
