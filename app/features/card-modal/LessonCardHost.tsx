import { useEffect, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useSearchParams } from 'react-router';
import { DeferredCardModal } from './DeferredCardModal';
import type { CardSelection } from '../../lib/cards/types';
import { requestJson } from '../../lib/api/client';


type LessonSource = NonNullable<CardSelection['lessonSource']>;
const lessonPath = (slug: string) => {
  const collection = slug.startsWith('life-') ? 'life' : 'nursery';
  return '/handbook/' + collection + '/lessons/' + encodeURIComponent(slug);
};
const cardQuery = (slug: string, id: string, fromSaved: boolean) => ({
  queryKey: ['private-lesson-card', slug, id, fromSaved ? 'saved' : 'lesson'],
  queryFn: ({ signal }: { signal: AbortSignal }) => requestJson<LessonSource>(
    lessonPath(slug) + '/cards/' + encodeURIComponent(id) + (fromSaved ? '?from=saved' : ''),
    { signal }
  ),
  retry: false,
});

export default function LessonCardRoute() {
  const { slug = '', id = '' } = useParams();
  const [searchParams] = useSearchParams();
  const fromSaved = searchParams.get('from') === 'saved';
  const collection = slug.startsWith('life-') ? 'life' : 'nursery';
  const lesson = lessonPath(slug);
  const seenKey = 'three-lans-' + collection + '-seen-v1';
  const lastKey = 'three-lans-' + collection + '-last-v1';
  const queryClient = useQueryClient();
  const query = useQuery(cardQuery(slug, id, fromSaved));
  // Fetch the neighbouring cards ahead of time so paging opens them at once.
  const prevNear = query.data?.prev;
  const nextNear = query.data?.next;
  useEffect(() => {
    for (const near of [prevNear, nextNear]) {
      if (near?.id) void queryClient.prefetchQuery(cardQuery(near.slug || slug, near.id, fromSaved));
    }
  }, [queryClient, slug, prevNear, nextNear, fromSaved]);
  // Record this card as seen and as the last one read on this device, for the lesson page and the
  // catalog's progress and "接着学". Nothing is sent.
  const loaded = Boolean(query.data);
  const position = query.data?.position;
  const total = query.data?.total;
  useEffect(() => {
    if (!loaded) return;
    if (!fromSaved) {
      try {
        localStorage.setItem(lastKey, JSON.stringify({ slug, id, n: position, total, at: Date.now() }));
      } catch { /* Optional. */ }
    }
    try {
      const all = JSON.parse(localStorage.getItem(seenKey) || '{}');
      if (!all || typeof all !== 'object' || Array.isArray(all)) return;
      const list: unknown[] = Array.isArray(all[slug]) ? all[slug] : [];
      if (list.includes(id)) return;
      all[slug] = [...list, id].slice(-500);
      localStorage.setItem(seenKey, JSON.stringify(all));
    } catch { /* Progress is optional. */ }
  }, [loaded, slug, id, position, total, seenKey, lastKey, fromSaved]);
  const selection = useMemo<CardSelection | null>(() => query.data ? {
    folder: slug, baseName: id, cardType: 'grammar_ja', title: query.data.title, lessonSource: query.data,
  } : null, [query.data, slug, id]);
  useEffect(() => {
    void import('./LessonCardNav');
    try {
      const theme = localStorage.getItem('three-lans-theme-v1');
      document.documentElement.dataset.theme = theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    } catch { /* Theme preference is optional. */ }
  }, []);
  function close() {
    if (window.parent !== window) window.parent.postMessage({ type: 'handbook:close-card', slug, id }, window.location.origin);
    else if (fromSaved) window.location.replace('/handbook/' + collection + '/saved#card-' + encodeURIComponent(slug) + '-' + encodeURIComponent(id));
    else window.location.replace(lesson + '#card-' + encodeURIComponent(id));
  }
  return <main className="lesson-card-host">{selection
    ? <DeferredCardModal key={slug + '/' + id} selection={selection} readOnly onClose={close} />
    : <section className="surface lesson-card-status" role="status"><p>{query.isError ? '这张课程学习卡暂不可用。' : '正在打开学习卡…'}</p>
      <button type="button" onClick={close}>{fromSaved ? '返回还想练' : '返回课程'}</button></section>}</main>;
}
