/** The progress events of the streaming endpoints. */
import type { PlanStage, PlanStreamEvent } from '../../../shared/api.ts';
import { throwIfAborted } from '../../lib/errors.ts';

export type PlanEmit = (event: PlanStreamEvent) => void | Promise<void>;

export function stageEvents(emit: PlanEmit, signal: AbortSignal) {
  const send = async (event: PlanStreamEvent): Promise<void> => {
    throwIfAborted(signal);
    await emit(event);
  };
  return {
    async stage<T>(this: void, stage: PlanStage, message: string, work: () => T | Promise<T>): Promise<T> {
      await send({ type: 'stage', stage, status: 'start', message });
      const result = await work();
      await send({ type: 'stage', stage, status: 'done' });
      return result;
    },
    skip: (stage: PlanStage, message: string) => send({ type: 'stage', stage, status: 'skipped', message }),
    /** `done`: how much of the stage is behind it, from 0 to 1. */
    progress: (message: string, done?: number) =>
      send({ type: 'progress', message, ...(done === undefined ? {} : { done }) }),
    /** Repeats `message` while a slow call runs, so that the screen does not look stuck. */
    async waiting<T>(this: void, message: string, everyMs: number, work: () => Promise<T>): Promise<T> {
      const timer = setInterval(
        () => void send({ type: 'progress', message }).catch(() => undefined),
        everyMs,
      );
      try {
        return await work();
      } finally {
        clearInterval(timer);
      }
    },
  };
}
