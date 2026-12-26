/**
 * Trip exports: GeoJSON, GPX and KML for map apps, plain text and Markdown, and a flat model for print.
 *
 * They show the itinerary exactly as given. To leave private details out of something that will be
 * passed on, export `toShareable(itinerary)`.
 */

import type { Activity, ActivityType, DayPlan, Itinerary, LatLng, TripLogistics } from './schemas.ts';
import { formatDistance, formatDuration, formatMoney } from './format.ts';
import { computeBudget } from './engine/budget.ts';
import { MINUTES_PER_DAY, formatDate, formatTime, tryParseTime } from './engine/time.ts';
import { getSelectedOption } from './engine/transport.ts';
import { activityMapsUrl, isValidCoordinates } from './links.ts';

/* ------------------------------------------------------------------ */
/* Geo formats                                                         */
/* ------------------------------------------------------------------ */

export interface GeoExport {
  content: string;
  /** Activities left out because they have no coordinates. */
  skipped: number;
}

interface Stop {
  activity: Activity;
  at: LatLng;
}

interface LocatedDay {
  day: DayPlan;
  stops: Stop[];
}

function locate(itinerary: Itinerary): { days: LocatedDay[]; skipped: number } {
  let skipped = 0;
  const days = itinerary.days.map((day) => ({
    day,
    stops: day.activities.flatMap((activity) => {
      const { coordinates } = activity;
      if (isValidCoordinates(coordinates)) return [{ activity, at: coordinates }];
      skipped += 1;
      return [];
    }),
  }));
  return { days, skipped };
}

const degrees = (value: number) => Number(value.toFixed(6));
const tripName = (itinerary: Itinerary) => itinerary.title.trim() || itinerary.destination.trim() || 'Trip';
const stopName = (activity: Activity) => activity.title.trim() || 'Untitled stop';
const dayName = (day: DayPlan) => `Day ${day.dayNumber}${day.title ? `: ${day.title}` : ''}`;
const stopNotes = (day: DayPlan, activity: Activity) =>
  [`${day.date} ${activity.time}`, activity.description, activity.location].filter(Boolean).join('\n');

export function toGeoJson(itinerary: Itinerary): GeoExport {
  const { days, skipped } = locate(itinerary);
  const features = days.flatMap(({ day, stops }) =>
    stops.map(({ activity, at }) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [degrees(at.lng), degrees(at.lat)] },
      properties: {
        name: stopName(activity),
        day: day.dayNumber,
        date: day.date,
        time: activity.time,
        durationMinutes: activity.durationMinutes,
        type: activity.type,
        description: activity.description,
        location: activity.location,
      },
    })),
  );
  return {
    content: JSON.stringify({ type: 'FeatureCollection', name: tripName(itinerary), features }, null, 2),
    skipped,
  };
}

/** Escapes text and removes characters that XML 1.0 cannot carry at all. */
function xml(text: string): string {
  return text
    .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const tag = (name: string, text: string) => (text ? `<${name}>${xml(text)}</${name}>` : '');
const XML_HEADER = '<?xml version="1.0" encoding="UTF-8"?>';

function gpxPoint(element: 'wpt' | 'rtept', at: LatLng, children: string): string {
  const lon = degrees(at.lng);
  // GPX longitudes stop short of 180: that meridian is written as -180.
  return `<${element} lat="${degrees(at.lat)}" lon="${lon === 180 ? -180 : lon}">${children}</${element}>`;
}

/** GPX 1.1: a waypoint per stop and a route per day. */
export function toGpx(itinerary: Itinerary): GeoExport {
  const { days, skipped } = locate(itinerary);
  const waypoints = days.flatMap(({ day, stops }) =>
    stops.map(({ activity, at }) =>
      gpxPoint(
        'wpt',
        at,
        tag('name', stopName(activity)) + tag('desc', stopNotes(day, activity)) + tag('type', activity.type),
      ),
    ),
  );
  const routes = days
    .filter(({ stops }) => stops.length > 0)
    .map(({ day, stops }) =>
      [
        `<rte>${tag('name', dayName(day))}<number>${day.dayNumber}</number>`,
        ...stops.map(({ activity, at }) => gpxPoint('rtept', at, tag('name', stopName(activity)))),
        '</rte>',
      ].join('\n'),
    );
  const content = [
    XML_HEADER,
    '<gpx version="1.1" creator="Cicerone" xmlns="http://www.topografix.com/GPX/1/1">',
    `<metadata>${tag('name', tripName(itinerary))}${tag('desc', itinerary.summary ?? '')}</metadata>`,
    ...waypoints,
    ...routes,
    '</gpx>',
    '',
  ].join('\n');
  return { content, skipped };
}

/** KML colours are written `aabbggrr`. */
const DAY_COLOURS = [
  'ff3b4cc8',
  'ffb4781f',
  'ff2ca033',
  'ff007fff',
  'ff9a3d6a',
  'ff8f8f00',
  'ff6314e0',
  'ff2a5a8c',
];

/** KML 2.2: a folder per day, each with its own marker colour. */
export function toKml(itinerary: Itinerary): GeoExport {
  const { days, skipped } = locate(itinerary);
  const styles = days.map(
    (_, i) =>
      `<Style id="day-${i + 1}"><IconStyle><color>${DAY_COLOURS[i % DAY_COLOURS.length]}</color></IconStyle></Style>`,
  );
  const folders = days.map(({ day, stops }, i) =>
    [
      `<Folder>${tag('name', dayName(day))}`,
      ...stops.map(
        ({ activity, at }) =>
          `<Placemark>${tag('name', stopName(activity))}${tag('description', stopNotes(day, activity))}` +
          `<styleUrl>#day-${i + 1}</styleUrl>` +
          `<Point><coordinates>${degrees(at.lng)},${degrees(at.lat)},0</coordinates></Point></Placemark>`,
      ),
      '</Folder>',
    ].join('\n'),
  );
  const content = [
    XML_HEADER,
    '<kml xmlns="http://www.opengis.net/kml/2.2">',
    `<Document>${tag('name', tripName(itinerary))}`,
    ...styles,
    ...folders,
    '</Document>',
    '</kml>',
    '',
  ].join('\n');
  return { content, skipped };
}

/* ------------------------------------------------------------------ */
/* Print model                                                         */
/* ------------------------------------------------------------------ */

export interface ExportOptions {
  /** BCP 47 tag for dates and money. Default `en`. */
  locale?: string;
  units?: 'metric' | 'imperial';
}

export interface PrintRow {
  id: string;
  type: ActivityType;
  /** "09:00 – 10:30", with "+1" when it ends the next day. */
  time: string;
  title: string;
  location: string;
  description: string;
  tips: string[];
  notes?: string;
  /** Formatted, "Free", or empty when there is nothing to say. */
  cost: string;
  costIsEstimate: boolean;
  /** "Walk · 12 min · 900 m" towards the following row. */
  travelToNext?: string;
  /** Messages of warnings worth acting on. */
  warnings: string[];
  mapsUrl?: string;
}

export interface PrintDay {
  dayNumber: number;
  date: string;
  dateLabel: string;
  title: string;
  summary?: string;
  city?: string;
  rows: PrintRow[];
  /** Activities and transport of the day; empty when nothing on it has a price. */
  cost: string;
}

export interface PrintModel {
  title: string;
  /** Destination, dates and party size. */
  subtitle: string;
  summary?: string;
  logistics: Array<{ label: string; value: string }>;
  days: PrintDay[];
  totals: {
    /** Empty when nothing in the trip has a price. */
    cost: string;
    /** Only for parties of two or more. */
    perPerson?: string;
    budget?: string;
    overBudget: boolean;
  };
}

function timeRange(activity: Activity): string {
  const start = tryParseTime(activity.time);
  if (start === null || activity.durationMinutes <= 0) return activity.time;
  const end = start + activity.durationMinutes;
  const nextDay = end >= MINUTES_PER_DAY ? ' +1' : '';
  return `${activity.time} – ${formatTime(end % MINUTES_PER_DAY)}${nextDay}`;
}

function printRow(activity: Activity, hasNext: boolean, itinerary: Itinerary, opts: ExportOptions): PrintRow {
  const money = (amount: number) => formatMoney(amount, itinerary.currency, opts.locale ?? 'en');
  const spent = activity.actualCost ?? activity.estimatedCost;
  const free = activity.actualCost === 0 || activity.priceDetail?.category === 'free';
  const option = hasNext ? getSelectedOption(activity.leg) : undefined;
  const travel = option && [
    option.label,
    formatDuration(option.durationMinutes),
    option.distanceMeters === undefined ? '' : formatDistance(option.distanceMeters, opts.units),
    option.cost ? money(option.cost) : '',
  ];
  const approximate = option?.source === 'estimate' || option?.source === 'llm' ? ' (estimate)' : '';
  const mapsUrl = activityMapsUrl(activity, itinerary);
  return {
    id: activity.id,
    type: activity.type,
    time: timeRange(activity),
    title: stopName(activity),
    location: activity.location,
    description: activity.description,
    tips: activity.tips ?? [],
    ...(activity.userNotes ? { notes: activity.userNotes } : {}),
    cost: spent > 0 ? money(spent) : free ? 'Free' : '',
    costIsEstimate: activity.actualCost === undefined && spent > 0,
    ...(travel ? { travelToNext: travel.filter(Boolean).join(' · ') + approximate } : {}),
    warnings: (activity.warnings ?? []).filter((w) => w.severity !== 'info').map((w) => w.message),
    ...(mapsUrl ? { mapsUrl } : {}),
  };
}

function logisticsLines(logistics: TripLogistics): PrintModel['logistics'] {
  const transfer = (t: TripLogistics['arrival']) =>
    t.location || t.time || t.reference
      ? [t.type, t.location, t.address, t.time, t.reference].filter(Boolean).join(' · ')
      : '';
  const { name, address } = logistics.accommodation;
  return [
    { label: 'Arrival', value: transfer(logistics.arrival) },
    { label: 'Departure', value: transfer(logistics.departure) },
    { label: 'Stay', value: [name, address].filter(Boolean).join(' · ') },
  ].filter((line) => line.value !== '');
}

export function toPrintModel(itinerary: Itinerary, opts: ExportOptions = {}): PrintModel {
  const locale = opts.locale ?? 'en';
  const budget = computeBudget(itinerary);
  const money = (amount: number) => formatMoney(amount, itinerary.currency, locale);
  // no price anywhere means that nobody knows, not that it costs nothing
  const sum = (amount: number) => (amount > 0 ? money(amount) : '');
  const dateLabel = (date: string) => formatDate(date, locale);

  const first = itinerary.days[0]?.date ?? itinerary.startDate;
  const last = itinerary.days.at(-1)?.date ?? first;
  const dates =
    first && last && first !== last
      ? `${dateLabel(first)} – ${dateLabel(last)}`
      : first
        ? dateLabel(first)
        : '';
  const travelers = itinerary.travelers ?? 1;
  const party = travelers > 1 ? `${travelers} travelers` : '';

  return {
    title: tripName(itinerary),
    subtitle: [itinerary.destination, dates, party].filter(Boolean).join(' · '),
    ...(itinerary.summary ? { summary: itinerary.summary } : {}),
    logistics: logisticsLines(itinerary.logistics),
    days: itinerary.days.map((day, dayIndex) => ({
      dayNumber: day.dayNumber,
      date: day.date,
      dateLabel: dateLabel(day.date),
      title: day.title ?? '',
      ...(day.summary ? { summary: day.summary } : {}),
      ...(day.city ? { city: day.city } : {}),
      rows: day.activities.map((a, i) => printRow(a, i < day.activities.length - 1, itinerary, opts)),
      cost: sum(budget.byDay[dayIndex]?.total ?? 0),
    })),
    totals: {
      cost: sum(budget.total),
      ...(travelers > 1 && budget.total > 0 ? { perPerson: money(budget.perPerson) } : {}),
      ...(budget.hasBudget ? { budget: money(itinerary.totalBudget) } : {}),
      overBudget: budget.overBudget,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Text                                                                */
/* ------------------------------------------------------------------ */

interface TextStyle {
  /** One line of literal text. */
  line: (text: string) => string;
  heading: (level: 1 | 2, text: string) => string;
  strong: (text: string) => string;
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Nothing in it may start a heading, list, link or HTML tag. */
function md(text: string): string {
  return oneLine(text)
    .replace(/[\\`*_[\]<>]/g, '\\$&')
    .replace(/^([#+-])/, '\\$1')
    .replace(/^(\d+)([.)])/, '$1\\$2');
}

const MARKDOWN: TextStyle = {
  line: md,
  heading: (level, text) => `${'#'.repeat(level)} ${text}`,
  strong: (text) => `**${text}**`,
};
const PLAIN: TextStyle = { line: oneLine, heading: (_, text) => text, strong: (text) => text };

function textRow(row: PrintRow, { line, strong }: TextStyle): string[] {
  const cost = row.cost ? ` (${row.costIsEstimate ? 'about ' : ''}${line(row.cost)})` : '';
  const location = row.location ? ` · ${line(row.location)}` : '';
  const details = [
    line(row.description),
    ...row.tips.map((tip) => `Tip: ${line(tip)}`),
    row.notes ? `Notes: ${line(row.notes)}` : '',
    ...row.warnings.map((warning) => `Check: ${line(warning)}`),
    row.travelToNext ? `Then: ${line(row.travelToNext)}` : '',
  ].filter(Boolean);
  return [
    `- ${strong(row.time)} ${line(row.title)}${location}${cost}`,
    ...details.map((detail) => `  - ${detail}`),
  ];
}

function asText(itinerary: Itinerary, opts: ExportOptions, style: TextStyle): string {
  const { line, heading, strong } = style;
  const model = toPrintModel(itinerary, opts);
  const blocks: string[][] = [[heading(1, line(model.title))]];
  if (model.subtitle) blocks.push([line(model.subtitle)]);
  if (model.summary) blocks.push([line(model.summary)]);
  if (model.logistics.length > 0) {
    blocks.push(model.logistics.map(({ label, value }) => `- ${strong(`${label}:`)} ${line(value)}`));
  }
  for (const day of model.days) {
    const title = [`Day ${day.dayNumber}`, day.dateLabel, line(day.title)].filter(Boolean).join(' · ');
    blocks.push([heading(2, title)]);
    if (day.summary) blocks.push([line(day.summary)]);
    blocks.push(
      day.rows.length > 0 ? day.rows.flatMap((row) => textRow(row, style)) : ['Nothing planned yet.'],
    );
  }
  const { cost, perPerson, budget } = model.totals;
  const totals = [
    cost ? `${strong('Estimated total:')} ${line(cost)}` : '',
    perPerson ? `${line(perPerson)} per person` : '',
    budget ? `${cost ? 'budget' : strong('Budget:')} ${line(budget)}` : '',
  ].filter(Boolean);
  if (totals.length > 0) blocks.push([totals.join(' · ')]);
  return `${blocks.map((block) => block.join('\n')).join('\n\n')}\n`;
}

/** A readable plan for a text file, which notes apps show with its headings and lists. */
export const toMarkdown = (itinerary: Itinerary, opts: ExportOptions = {}) =>
  asText(itinerary, opts, MARKDOWN);

/** The same plan for pasting into a chat or mail, which would show markup as it is. */
export const toPlainText = (itinerary: Itinerary, opts: ExportOptions = {}) => asText(itinerary, opts, PLAIN);
