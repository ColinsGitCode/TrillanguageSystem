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
  const lesson = '/handbook/nursery/lessons/' + encodeURIComponent(slug);
  const queryClient = useQueryClient();
  const query = useQuery(cardQuery(lesson, slug, id));
  // Fetch the neighbouring cards ahead of time so paging opens them at once.
  const prevId = query.data?.prev?.id;
  const nextId = query.data?.next?.id;
  useEffect(() => {
    for (const near of [prevId, nextId]) if (near) void queryClient.prefetchQuery(cardQuery(lesson, slug, near));
  }, [queryClient, lesson, slug, prevId, nextId]);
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
