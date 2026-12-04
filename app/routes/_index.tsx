import { lazy, Suspense } from 'react';
import { useParams } from 'react-router';
import type { Route } from './+types/_index';
import { CardsFactory } from '../features/factory/CardsFactory';
import '../styles/factory.css';

// Only /lesson-card/... needs the lesson card host, so it stays out of the Cards Factory's first load.
const LessonCardHost = lazy(() => import('../features/card-modal/LessonCardHost'));

export const meta: Route.MetaFunction = ({ params }) => [
  { title: 'slug' in params ? '完整学习卡 · Three LANS' : 'Cards Factory - Three LANS' }
];

export default function CardsFactoryRoute() {
  return useParams().slug ? <Suspense fallback={null}><LessonCardHost /></Suspense> : <CardsFactory />;
}
