import { useParams } from 'wouter';
import { PrintPage as Print } from '../../features/share/index.ts';

export function PrintPage() {
  const { id = '' } = useParams();
  return <Print key={id} tripId={id} />;
}
