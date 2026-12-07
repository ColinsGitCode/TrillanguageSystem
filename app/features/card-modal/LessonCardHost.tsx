import { useEffect, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { DeferredCardModal } from './DeferredCardModal';
import type { CardSelection } from '../factory/types';
import { requestJson } from '../../lib/api/client';


type LessonSource = NonNullable<CardSelection['lessonSource']>;
const cardQuery = (lesson: string, slug: string, id: string) => ({
  queryKey: ['private-lesson-card', slug, id],
  queryFn: ({ signal }: { signal: AbortSignal }) => requestJson<LessonSource>(lesson + '/cards/' + encodeURIComponent(id), { signal }),
  retry: false,
});

export default function LessonCardRoute() {
  const { slug = '', id = '' } = useParams();
  const collection = slug.startsWith('life-') ? 'life' : 'nursery';
  const lesson = '/handbook/' + collection + '/lessons/' + encodeURIComponent(slug);
  const seenKey = 'three-lans-' + collection + '-seen-v1';
  const lastKey = 'three-lans-' + collection + '-last-v1';
  const queryClient = useQueryClient();
  const query = useQuery(cardQuery(lesson, slug, id));
  // Fetch the neighbouring cards ahead of time so paging opens them at once.
  const prevId = query.data?.prev?.id;
  const nextId = query.data?.next?.id;
  useEffect(() => {
    for (const near of [prevId, nextId]) if (near) void queryClient.prefetchQuery(cardQuery(lesson, slug, near));
  }, [queryClient, lesson, slug, prevId, nextId]);
  // Record this card as seen and as the last one read on this device, for the lesson page and the
  // catalog's progress and "接着学". Nothing is sent.
  const loaded = Boolean(query.data);
  const position = query.data?.position;
  const total = query.data?.total;
  useEffect(() => {
    if (!loaded) return;
    try {
      localStorage.setItem(lastKey, JSON.stringify({ slug, id, n: position, total, at: Date.now() }));
    } catch { /* Optional. */ }
    try {
      const all = JSON.parse(localStorage.getItem(seenKey) || '{}');
      if (!all || typeof all !== 'object' || Array.isArray(all)) return;
      const list: unknown[] = Array.isArray(all[slug]) ? all[slug] : [];
      if (list.includes(id)) return;
      all[slug] = [...list, id].slice(-500);
      localStorage.setItem(seenKey, JSON.stringify(all));
    } catch { /* Progress is optional. */ }
  }, [loaded, slug, id, position, total, seenKey, lastKey]);
  const selection = useMemo<CardSelection | null>(() => query.data ? {
    folder: slug, baseName: id, cardType: 'grammar_ja', title: query.data.title, lessonSource: query.data,
  } : null, [query.data, slug, id]);
  useEffect(() => {
    try {
      const theme = localStorage.getItem('three-lans-theme-v1');
      document.documentElement.dataset.theme = theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    } catch { /* Theme preference is optional. */ }
  }, []);
  function close() {
    if (window.parent !== window) window.parent.postMessage({ type: 'handbook:close-card', id }, window.location.origin);
    else window.location.replace(lesson + '#card-' + encodeURIComponent(id));
  }
  return <main className="lesson-card-host">{selection
    ? <DeferredCardModal key={id} selection={selection} readOnly onClose={close} />
    : <section className="surface lesson-card-status" role="status"><p>{query.isError ? '这张课程学习卡暂不可用。' : '正在打开学习卡…'}</p>
      <button type="button" onClick={close}>返回课程</button></section>}</main>;
}
