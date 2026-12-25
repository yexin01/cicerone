import { useCapabilities } from '../../lib/config.ts';
import { useOnlineStatus } from '../../lib/hooks/useOnlineStatus.ts';

/** Why new plans and ideas cannot be asked for right now; `null` when they can. */
export function usePlanningProblem(): 'offline' | 'no-model' | null {
  const { status, canPlan } = useCapabilities();
  const online = useOnlineStatus();
  if (!online || status === 'offline') return 'offline';
  return status === 'ready' && !canPlan ? 'no-model' : null;
}
