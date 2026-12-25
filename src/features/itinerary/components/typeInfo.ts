import {
  Bed,
  Bus,
  CircleDashed,
  Clock3,
  Landmark,
  MapPin,
  Moon,
  ShoppingBag,
  Sofa,
  TreePine,
  Utensils,
  type LucideIcon,
} from 'lucide-react';
import { ActivityTypeSchema, type ActivityType } from '../../../../shared/schemas.ts';

export const TYPES: Record<ActivityType, { label: string; icon: LucideIcon }> = {
  food: { label: 'Food', icon: Utensils },
  culture: { label: 'Culture', icon: Landmark },
  nature: { label: 'Nature', icon: TreePine },
  leisure: { label: 'Leisure', icon: Sofa },
  shopping: { label: 'Shopping', icon: ShoppingBag },
  nightlife: { label: 'Nightlife', icon: Moon },
  transport: { label: 'Transport', icon: Bus },
  logistics: { label: 'Logistics', icon: Bed },
  blocked: { label: 'Blocked time', icon: Clock3 },
  custom: { label: 'Your own', icon: MapPin },
};

export const UNKNOWN_TYPE_ICON = CircleDashed;

export const typeOptions = () =>
  ActivityTypeSchema.options.map((value) => ({ value, label: TYPES[value].label }));
