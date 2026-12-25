import { CircleUserRound, Luggage, Route } from 'lucide-react';

export const primaryNavigation = [
  { href: '/plan', label: 'Plan', icon: Route, matches: (path: string) => path === '/plan' },
  {
    href: '/trips',
    label: 'My trips',
    icon: Luggage,
    matches: (path: string) => path === '/trips' || path.startsWith('/trip/'),
  },
  {
    href: '/profile',
    label: 'Profile',
    icon: CircleUserRound,
    matches: (path: string) => path === '/profile',
  },
] as const;
