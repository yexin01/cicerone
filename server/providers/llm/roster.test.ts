import { describe, expect, it, vi } from 'vitest';
import { createRoster } from './roster.ts';

/** The models of a tier, best first, and what the list of the key holds besides. */
function setup(models: string[], opts: { listed?: string[]; own?: string } = {}) {
  const others = vi.fn(() => Promise.resolve(opts.listed ?? []));
  const known = [...models];
  const shut = new Set<string>();
  const isOpen = (model: string) => !shut.has(model);
  const roster = createRoster({
    selector: { candidates: () => known.filter(isOpen), others, isOpen },
    tier: 'fast',
    own: opts.own,
  });
  const asked: string[] = [];
  const ask = (model: string | undefined) => {
    if (!model) return;
    roster.note(model);
    asked.push(model);
  };
  return {
    roster,
    known,
    shut,
    others,
    asked,
    fresh: () => ask(roster.fresh()),
    /** The next one while all that were asked before stay silent. */
    another: () => ask(roster.another(asked)),
  };
}

describe('whom to ask', () => {
  it('repeats the first silent request, then goes to whoever was asked least', () => {
    const { roster, asked, fresh, another } = setup(['a', 'b', 'c']);
    fresh();
    for (let i = 0; i < 8; i++) another();
    expect(asked.join('')).toBe('aabcbcabc');
    expect(roster.size()).toBe(9);
  });

  it('goes on to those that do not know the request yet when one fails', () => {
    const { roster, asked, fresh } = setup(['a', 'b']);
    fresh();
    fresh();
    fresh();
    expect(asked).toEqual(['a', 'b']);
    expect(roster.fresh()).toBeUndefined();
  });

  it('repeats the first one that is silent, not one that has failed', () => {
    const { roster, asked, fresh } = setup(['a', 'b', 'c']);
    fresh();
    roster.drop('a');
    fresh();
    expect(roster.another(['b'])).toBe('b');
    roster.note('b');
    expect(roster.another(['b'])).toBe('c');
    expect(asked).toEqual(['a', 'b']);
  });

  it('follows the order of the moment', () => {
    const { roster, known } = setup(['a', 'b', 'c']);
    roster.note('a');
    known.splice(0, 3, 'c', 'b', 'a');
    expect(roster.fresh()).toBe('c');
  });

  it('starts with the model of the conversation, even if it is none of the usual ones', () => {
    const { asked, fresh, another } = setup(['a', 'b'], { own: 'x' });
    fresh();
    for (let i = 0; i < 8; i++) another();
    expect(asked.join('')).toBe('xxabababx');
  });

  it.each([
    ['', {}],
    [', not even if it is that of the conversation', { own: 'a' }],
  ])('leaves out one that has no quota until it has%s', (_name, opts) => {
    const { shut, asked, fresh, another } = setup(['a', 'b'], opts);
    fresh();
    shut.add('a');
    fresh();
    another();
    another();
    expect(asked.join('')).toBe('abbb');
    shut.clear();
    another();
    expect(asked.join('')).toBe('abbba');
  });

  it('never goes back to one that has said no', () => {
    const { roster, fresh } = setup(['a', 'b']);
    fresh();
    expect(roster.another(['a'])).toBe('a');
    roster.drop('b');
    expect([roster.fresh(), roster.another(['a'])]).toEqual([undefined, 'a']);
    roster.drop('a');
    expect(roster.another(['a'])).toBeUndefined();
  });

  it('reads the list once all are silent, and does not wait for it', async () => {
    const { others, asked, fresh, another } = setup(['a', 'b'], { listed: ['x', 'y'] });
    fresh();
    another();
    another();
    expect(others).not.toHaveBeenCalled();
    another();
    expect(asked.join('')).toBe('aabb');
    await Promise.resolve();
    for (let i = 0; i < 4; i++) another();
    expect(asked.join('')).toBe('aabbxyxy');
    expect(others).toHaveBeenCalledOnce();
  });
});
