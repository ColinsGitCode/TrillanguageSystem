import { useParams } from 'react-router';
import LessonCardHost from '../features/card-modal/LessonCardHost';
import type { Route } from './+types/_index';
import { CardsFactory } from '../features/factory/CardsFactory';
import '../styles/factory.css';

export const meta: Route.MetaFunction = ({ params }) => [
  { title: 'slug' in params ? '完整学习卡 · Three LANS' : 'Cards Factory - Three LANS' }
];

export default function CardsFactoryRoute() {
  return useParams().slug ? <LessonCardHost /> : <CardsFactory />;
}
