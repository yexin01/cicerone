/** Whom one request goes to, one model after the other. */
import type { LlmTier } from '../../types.ts';
import type { ModelSelector } from './models.ts';

export interface Roster {
  /** How many requests have been made. */
  size: () => number;
  /** Counts a request. */
  note: (model: string) => void;
  /** This model has given its answer to the request, and it is no. */
  drop: (model: string) => void;
  /** The best of those that do not know the request yet. */
  fresh: () => string | undefined;
  /** Whom to ask as well when none of the models `asked` so far says anything. */
  another: (asked: string[]) => string | undefined;
  /** Finds out about further models. */
  lookUp: () => Promise<void>;
}

export function createRoster(opts: {
  selector: Pick<ModelSelector, 'candidates' | 'others' | 'isOpen'>;
  tier: LlmTier;
  scope?: string;
  /** Who has spoken in this conversation so far, and so comes first. */
  own?: string;
}): Roster {
  const { selector, tier, scope, own } = opts;
  const times = new Map<string, number>();
  const dropped = new Set<string>();
  let others: string[] = [];
  let lookup: Promise<void> | undefined;
  let isRepeated = false;

  const count = (model: string) => times.get(model) ?? 0;
  /** One that was out of quota is back as soon as it may be asked again. */
  const mayBeAsked = (model: string) =>
    !dropped.has(model) && (count(model) === 0 || selector.isOpen(model, scope));
  const everyone = () =>
    [...new Set([...selector.candidates(tier, scope), ...others, ...(own ? [own] : [])])].filter(mayBeAsked);
  const lookUp = () =>
    (lookup ??= selector.others(tier, scope).then((found) => {
      others = found;
    }));

  return {
    size: () => [...times.values()].reduce((sum, n) => sum + n, 0),
    note: (model) => void times.set(model, count(model) + 1),
    drop: (model) => void dropped.add(model),
    fresh: () => (own && count(own) === 0 ? own : everyone().find((model) => count(model) === 0)),

    another(asked) {
      if (!isRepeated) {
        // more often a single request hangs than all of a model, so the first silent one gets another
        isRepeated = true;
        return asked.at(-1);
      }
      const models = everyone();
      const least = Math.min(...models.map(count));
      // nobody waits for the list now, but it may be there when it is needed next
      if (least > 0) void lookUp();
      return models.find((model) => count(model) === least);
    },

    lookUp,
  };
}
