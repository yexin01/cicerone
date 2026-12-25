import { useParams } from 'wouter';
import { SharedTripPage as Shared } from '../../features/share/index.ts';

export function SharedTripPage() {
  const { token = '' } = useParams();
  return <Shared key={token} token={token} />;
}
