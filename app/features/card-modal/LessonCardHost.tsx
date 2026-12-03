import { useEffect, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { DeferredCardModal } from './DeferredCardModal';
import type { CardSelection } from '../factory/types';
import { requestJson } from '../../lib/api/client';


export default function LessonCardRoute() {
  const { slug = '', id = '' } = useParams();
  const lesson = '/handbook/nursery/lessons/' + encodeURIComponent(slug);
  const query = useQuery({
    queryKey: ['private-lesson-card', slug, id],
    queryFn: ({ signal }) => requestJson<NonNullable<CardSelection['lessonSource']>>(lesson + '/cards/' + encodeURIComponent(id), { signal }),
    retry: false,
  });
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
    if (window.parent !== window) window.parent.postMessage('handbook:close-card', window.location.origin);
    else window.location.replace(lesson + '#card-' + encodeURIComponent(id));
  }
  return <main className="lesson-card-host">{selection
    ? <DeferredCardModal selection={selection} readOnly onClose={close} />
    : <section className="surface lesson-card-status" role="status"><p>{query.isError ? '这张课程学习卡暂不可用。' : '正在打开学习卡…'}</p>
      <button type="button" onClick={close}>返回课程</button></section>}</main>;
}
