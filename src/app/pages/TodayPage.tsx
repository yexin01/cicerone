import { useParams } from 'wouter';
import { TodayScreen } from '../trip/TodayScreen.tsx';

export function TodayPage() {
  const { id = '' } = useParams();
  return <TodayScreen key={id} tripId={id} />;
}
