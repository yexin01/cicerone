/** What the traveler depends on, a way in and something to eat, against what is known about a place. */
import { countLabel } from '../../../shared/format.ts';
import type { Activity, ActivityType, PlaceDetails, TravelPreferences } from '../../../shared/schemas.ts';
import { STRUCTURAL } from './board.ts';

/**
 * Why a real place does not work for this traveler. One that nothing is known about may still do:
 * `needsNotes` says how many of those there are.
 */
export function unsuitable(
  { mobility, dietary = [] }: TravelPreferences,
  type: ActivityType,
  details?: PlaceDetails | null,
): string | undefined {
  if (mobility === 'wheelchair' && details?.accessibility?.wheelchairAccessibleEntrance === false) {
    return 'no wheelchair-accessible entrance';
  }
  if (type !== 'food') return undefined;
  const { servesVegetarianFood, servesVeganFood } = details?.attributes ?? {};
  const isVegan = dietary.includes('vegan');
  if (isVegan && servesVeganFood === false) return 'no vegan food';
  if ((isVegan || dietary.includes('vegetarian')) && servesVegetarianFood === false) {
    return 'no vegetarian food';
  }
  return undefined;
}

/** Places say something about two diets only: of any other, and of an allergy, nothing is known. */
function caters(dietary: readonly string[], details: PlaceDetails | undefined): boolean {
  const { servesVegetarianFood, servesVeganFood } = details?.attributes ?? {};
  return dietary.every((need) =>
    need === 'vegetarian' ? servesVegetarianFood || servesVeganFood : need === 'vegan' && servesVeganFood,
  );
}

/** At how many of these stops nobody confirmed what the traveler depends on; `which` ones, if not all. */
export function needsNotes(
  { mobility, dietary = [] }: TravelPreferences,
  stops: readonly Activity[],
  detailsOf: (stop: Activity) => PlaceDetails | undefined,
  which: '' | 'new ' = '',
): string[] {
  const visits = stops.filter((a) => !STRUCTURAL.has(a.type));
  const note = (subject: string, among: Activity[], thing: string, sure: (d?: PlaceDetails) => boolean) => {
    const confirmed = among.filter((stop) => sure(detailsOf(stop))).length;
    if (confirmed === among.length) return [];
    return confirmed === 0
      ? [`${subject} is not confirmed for any ${thing}: ask before you go.`]
      : [`${subject} is confirmed for ${confirmed} of ${countLabel(among.length, thing)}: ask the others.`];
  };
  return [
    ...(mobility === 'wheelchair'
      ? note(
          'Wheelchair access',
          visits,
          `${which}stop`,
          (d) => d?.accessibility?.wheelchairAccessibleEntrance === true,
        )
      : []),
    ...(dietary.length > 0
      ? note(
          'Food for your diet',
          visits.filter((a) => a.type === 'food'),
          `${which}meal`,
          (d) => caters(dietary, d),
        )
      : []),
  ];
}
