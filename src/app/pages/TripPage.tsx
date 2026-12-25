import { useParams } from 'wouter';
import { TripScreen } from '../trip/TripScreen.tsx';

export function TripPage() {
  const { id = '' } = useParams();
  // Keyed: nothing on screen may carry over from one trip to another.
  return <TripScreen key={id} tripId={id} />;
}
