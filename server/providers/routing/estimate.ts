/**
 * Keyless travel estimator: straight-line distance with a detour factor and typical urban speeds.
 * The last resort of every routing chain, so it never throws.
 */
import type { LatLng, TransportOption, TravelMode } from '../../../shared/schemas.ts';
import type { LegQuery, MatrixQuery, RoutingProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';

const DETOUR = 1.3;
const EARTH_RADIUS_M = 6_371_000;
const TRANSIT_MIN_METERS = 800;

const PROFILES: Record<TravelMode, { label: string; kmh: number; extraMinutes: number }> = {
  walk: { label: 'Walk', kmh: 4.8, extraMinutes: 0 },
  bicycle: { label: 'Bike', kmh: 15, extraMinutes: 0 },
  transit: { label: 'Public transport', kmh: 18, extraMinutes: 6 },
  drive: { label: 'Drive', kmh: 25, extraMinutes: 4 },
};

// Rough units per euro, only to give fares the right order of magnitude.
const PER_EUR: Record<string, number> = {
  EUR: 1,
  USD: 1.1,
  GBP: 0.85,
  CHF: 0.95,
  AUD: 1.7,
  CAD: 1.5,
  JPY: 160,
  CNY: 7.9,
  CZK: 25,
  DKK: 7.5,
  NOK: 11.5,
  SEK: 11.3,
  PLN: 4.3,
  TRY: 38,
  THB: 37,
  INR: 95,
  MAD: 10.8,
};

export function haversineMeters(a: LatLng, b: LatLng): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

function minutes(mode: TravelMode, meters: number): number {
  if (meters < 1) return 0;
  const { kmh, extraMinutes } = PROFILES[mode];
  return Math.max(1, Math.round((meters / 1000 / kmh) * 60 + extraMinutes));
}

/** A fare in the itinerary currency, or nothing when we have no idea of its scale. */
function fare(euros: number, currency = 'EUR'): { cost?: number } {
  const factor = PER_EUR[currency.toUpperCase()];
  return factor === undefined ? {} : { cost: Math.round(euros * factor) };
}

export function estimateOptions(
  origin: LatLng,
  destination: LatLng,
  modes: readonly TravelMode[],
  opts: { travelers?: number; currency?: string } = {},
): TransportOption[] {
  const meters = Math.round(haversineMeters(origin, destination) * DETOUR);
  const travelers = Math.max(1, opts.travelers ?? 1);
  const options: TransportOption[] = [];

  for (const mode of new Set(modes)) {
    // nobody waits for a bus to go a few hundred metres
    if (mode === 'transit' && meters <= TRANSIT_MIN_METERS) continue;
    const base = {
      id: mode,
      mode,
      label: PROFILES[mode].label,
      durationMinutes: minutes(mode, meters),
      distanceMeters: meters,
      source: 'estimate' as const,
    };
    if (mode === 'walk' || mode === 'bicycle') options.push({ ...base, cost: 0 });
    else if (mode === 'transit') options.push({ ...base, ...fare(1.8 * travelers, opts.currency) });
    else {
      options.push(base);
      if (meters >= 1) {
        const cars = Math.ceil(travelers / 4);
        options.push({
          ...base,
          id: 'taxi',
          mode: 'taxi',
          label: 'Taxi',
          ...fare((3.5 + (1.4 * meters) / 1000) * cars, opts.currency),
        });
      }
    }
  }
  return options;
}

export function createEstimateRouting(_ctx?: ProviderContext): RoutingProvider {
  return {
    id: 'estimate',
    computeLeg(q: LegQuery) {
      const from = q.origin.location;
      const to = q.destination.location;
      return Promise.resolve(from && to ? estimateOptions(from, to, q.modes, q) : []);
    },
    computeMatrix(q: MatrixQuery) {
      const pairs = q.points.map((a, i) =>
        q.points.map((b, j) => {
          if (i === j) return { minutes: 0, meters: 0 };
          if (!a.location || !b.location) return null;
          const meters = Math.round(haversineMeters(a.location, b.location) * DETOUR);
          // a "transit" trip that short is walked, which keeps the matrix free of holes
          const mode = q.mode === 'transit' && meters <= TRANSIT_MIN_METERS ? 'walk' : q.mode;
          return { minutes: minutes(mode, meters), meters };
        }),
      );
      return Promise.resolve({
        durationsMinutes: pairs.map((row) => row.map((cell) => cell?.minutes ?? null)),
        distancesMeters: pairs.map((row) => row.map((cell) => cell?.meters ?? null)),
      });
    },
  };
}
