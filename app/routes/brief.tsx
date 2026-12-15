import type { Route } from './+types/brief';
import { DailyBriefPage } from '../features/brief/DailyBriefPage';
import '../styles/brief.css';

export const meta: Route.MetaFunction = () => [{ title: '每日时政 - Three LANS' }];

export default function BriefRoute() {
  return <DailyBriefPage />;
}
