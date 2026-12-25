/** Labels for the choices of the form, shared by the fields and the summaries. */

export const COMPANION_OPTIONS = [
  { value: '', label: 'No preference' },
  { value: 'solo', label: 'Just me' },
  { value: 'couple', label: 'A couple' },
  { value: 'family', label: 'Family with children' },
  { value: 'friends', label: 'Friends' },
  { value: 'group', label: 'A group' },
] as const;

export const STYLE_OPTIONS = [
  { value: '', label: 'No preference' },
  { value: 'budget', label: 'Keep it cheap' },
  { value: 'mid', label: 'Mid-range' },
  { value: 'premium', label: 'Premium' },
  { value: 'luxury', label: 'Luxury' },
] as const;

export const MODE_OPTIONS = [
  { id: 'walk', label: 'Walking' },
  { id: 'transit', label: 'Public transport' },
  { id: 'drive', label: 'Car or taxi' },
  { id: 'bicycle', label: 'Bicycle' },
] as const;

export const MOBILITY_OPTIONS = [
  { value: 'none', label: 'No limits' },
  { value: 'limited_walking', label: 'Limited walking' },
  { value: 'wheelchair', label: 'Wheelchair' },
  { value: 'stroller', label: 'Stroller' },
] as const;

export const TRANSFER_OPTIONS = [
  { value: 'flight', label: 'Plane' },
  { value: 'train', label: 'Train' },
  { value: 'car', label: 'Car' },
  { value: 'bus', label: 'Bus' },
] as const;
