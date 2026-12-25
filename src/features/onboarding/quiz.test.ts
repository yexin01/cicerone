import { describe, expect, it } from 'vitest';
import { INTEREST_OPTIONS, createDefaultProfile } from '../../../shared/profile.ts';
import { renderProfileForPrompt, updateAffinities } from '../../../shared/personalization.ts';
import { PAIRS, applyAnswers, startingAnswers, type Answers } from './quiz.ts';

const none: Answers = { picks: {}, dietary: [] };

describe('setup answers', () => {
  it('asks about eight things, each with two sides', () => {
    expect(PAIRS).toHaveLength(8);
    expect(new Set(PAIRS.map((pair) => pair.id)).size).toBe(8);
    const offered = new Set<string>(INTEREST_OPTIONS.map((o) => o.id));
    for (const choice of PAIRS.flatMap((pair) => pair.choices)) {
      for (const id of choice.interests) expect(offered).toContain(id);
      // the same form behaviour is recorded in, so that the two add up
      for (const tag of choice.tags) {
        expect(
          Object.keys(
            updateAffinities({}, { kind: 'like', activity: { title: '', type: '', tags: [tag] }, at: '' }),
          ),
        ).toEqual([tag]);
      }
    }
  });

  it('turns picks into interests and affinities, and never into dislikes', () => {
    const patch = applyAnswers(createDefaultProfile(), {
      ...none,
      picks: { eating: 0, energy: 0, hours: 1 },
    });
    expect(patch.interests).toEqual(['food', 'local_life', 'nature', 'adventure', 'photography']);
    expect(patch.affinities).toEqual({
      'street-food': 0.4,
      market: 0.4,
      nature: 0.4,
      hiking: 0.4,
      // both the hike and the early start point at views
      viewpoint: 0.6,
      photography: 0.4,
    });
    expect(Object.values(patch.affinities).every((score) => score > 0)).toBe(true);
    expect(patch.preferences).toEqual({ dietary: undefined });
  });

  it('gives the same result every time and keeps what was already stronger', () => {
    const profile = { ...createDefaultProfile(), interests: ['art'], affinities: { market: 0.9, bar: -0.5 } };
    const answers: Answers = { ...none, picks: { eating: 0, hours: 0 } };
    const once = applyAnswers(profile, answers);
    expect(applyAnswers(profile, answers)).toEqual(once);
    expect(applyAnswers({ ...profile, ...once }, answers)).toEqual(once);
    expect(once.affinities.market).toBe(0.9);
    expect(once.affinities.bar).toBe(0.4);
    expect(once.interests[0]).toBe('art');
  });

  it('changes pace, budget and needs only where answered', () => {
    const profile = {
      ...createDefaultProfile(),
      preferences: { pace: 'packed' as const, dietary: ['vegan'], notes: 'Early riser' },
    };
    expect(startingAnswers(profile)).toMatchObject({ pace: 'packed', dietary: ['vegan'] });
    const patch = applyAnswers(profile, { picks: {}, budgetStyle: 'mid', dietary: [], mobility: 'stroller' });
    expect(patch.preferences).toEqual({
      pace: 'packed',
      budgetStyle: 'mid',
      mobility: 'stroller',
      notes: 'Early riser',
      dietary: undefined,
    });
  });

  it('is something the planner can use', () => {
    const profile = createDefaultProfile();
    const patch = applyAnswers(profile, { picks: { culture: 1 }, pace: 'relaxed', dietary: ['halal'] });
    const text = renderProfileForPrompt({ ...profile, ...patch });
    expect(text).toContain('- Pace: relaxed');
    expect(text).toContain('- Dietary needs (must respect): halal');
    expect(text).toContain('- Tends to enjoy: art, museum');
  });
});
