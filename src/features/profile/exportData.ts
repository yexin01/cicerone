/**
 * "Download my data": everything the profile store keeps about the traveler, as a readable document
 * and as JSON. Trips, conversations and searches are not part of the profile and are not included.
 */

import { AVOID_OPTIONS, DIETARY_OPTIONS, INTEREST_OPTIONS } from '../../../shared/profile.ts';
import type { MemoryItem, PreferenceSignal, TravelerProfile } from '../../../shared/profile.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import {
  BUDGET_OPTIONS,
  KIND_LABELS,
  KIND_ORDER,
  MOBILITY_OPTIONS,
  PACE_OPTIONS,
  SOURCE_LABELS,
} from '../onboarding/index.ts';
import { COMPANION_OPTIONS, TRANSPORT_OPTIONS, labelOf, languageName } from './options.ts';

export interface ProfileExport {
  app: 'Cicerone';
  format: 'cicerone-profile';
  version: 1;
  exportedAt: string;
  profile: TravelerProfile;
  learning: {
    enabled: boolean;
    waitingForApproval: MemoryItem[];
    questionedMemoryIds: string[];
    /** Wording of what was turned down or deleted, so that it is not suggested again. */
    turnedDown: string[];
    actionsNotYetLearnedFrom: PreferenceSignal[];
  };
}

export function collectExport(now = new Date()): ProfileExport {
  const store = useProfileStore.getState();
  store.syncFromStorage();
  const { profile, learningEnabled, suggestions, contradicted, rejected, pendingSignals } =
    useProfileStore.getState();
  return structuredClone({
    app: 'Cicerone',
    format: 'cicerone-profile',
    version: 1,
    exportedAt: now.toISOString(),
    profile,
    learning: {
      enabled: learningEnabled,
      waitingForApproval: suggestions,
      questionedMemoryIds: contradicted,
      turnedDown: rejected,
      actionsNotYetLearnedFrom: pendingSignals,
    },
  });
}

export const toJson = (data: ProfileExport): string => `${JSON.stringify(data, null, 2)}\n`;

/** The traveler's words on one line, unable to turn into links, images or markup. */
const md = (text: string): string =>
  text
    .replace(/\s+/g, ' ')
    .replace(/[\\`*[\]<>]/g, '\\$&')
    .trim();

const day = (iso: string): string => iso.slice(0, 10);

const SIGNAL_VERBS: Record<PreferenceSignal['kind'], string> = {
  like: 'Liked',
  dislike: 'Disliked',
  removed: 'Removed',
  added: 'Added',
  locked: 'Locked',
  replaced: 'Replaced',
  chat: 'Said',
  wishlist: 'Saved',
};

function signalLine(signal: PreferenceSignal): string {
  const { activity } = signal;
  const what = activity
    ? `“${md(activity.title)}” (${md(activity.type)}${
        activity.destination ? `, ${md(activity.destination)}` : ''
      })${activity.tags?.length ? `, tagged ${activity.tags.map(md).join(', ')}` : ''}`
    : `“${md(signal.text ?? '')}”`;
  return `- ${SIGNAL_VERBS[signal.kind]} ${what} on ${day(signal.at)}`;
}

function memoryLine(memory: MemoryItem): string {
  const from = [
    SOURCE_LABELS[memory.source],
    memory.evidence ? md(memory.evidence) : null,
    `saved ${day(memory.createdAt)}`,
  ];
  return `- ${md(memory.text)} (${from.filter(Boolean).join('; ')})`;
}

export function toMarkdown(data: ProfileExport): string {
  const { profile, learning } = data;
  const prefs = profile.preferences;
  const out: string[] = [
    '# What Cicerone knows about you',
    '',
    `Exported on ${day(data.exportedAt)}. Trips, conversations and searches are kept separately and are not in this file.`,
  ];
  const section = (title: string, lines: string[], empty = 'Nothing saved.') => {
    out.push('', `## ${title}`, '', ...(lines.length > 0 ? lines : [empty]));
  };
  const fields = (pairs: Array<[string, string | undefined]>) =>
    pairs.flatMap(([label, value]) => (value ? [`- ${label}: ${value}`] : []));
  const list = (values: string[] | undefined, options: ReadonlyArray<{ id: string; label: string }> = []) =>
    values?.length
      ? values.map((value) => md(options.find((o) => o.id === value)?.label ?? value)).join(', ')
      : undefined;
  const text = (value: string | undefined) => (value ? md(value) : undefined);

  section(
    'About you',
    fields([
      ['Name', text(profile.displayName)],
      ['Home city', text(profile.homeCity)],
      ['Home airport', text(profile.homeAirport)],
      ['Home currency', text(profile.homeCurrency)],
      ['Language', prefs.language ? md(languageName(prefs.language)) : undefined],
      ['Units', profile.units === 'imperial' ? 'Miles' : 'Kilometres'],
    ]),
  );
  section(
    'Travel style',
    fields([
      ['Pace', labelOf(PACE_OPTIONS, prefs.pace)],
      ['Day starts', prefs.dayStart],
      ['Day ends', prefs.dayEnd],
      ['Budget style', labelOf(BUDGET_OPTIONS, prefs.budgetStyle)],
      ['Getting around', list(prefs.transportModes?.map((mode) => labelOf(TRANSPORT_OPTIONS, mode) ?? mode))],
      ['Interests', list(profile.interests, INTEREST_OPTIONS)],
      ['Loves', list(prefs.loves)],
      ['Avoid', list(prefs.avoid, AVOID_OPTIONS)],
      ['In your words', text(prefs.notes)],
    ]),
  );
  section(
    'Needs',
    fields([
      ['Food', list(prefs.dietary, DIETARY_OPTIONS)],
      ['Mobility and access', labelOf(MOBILITY_OPTIONS, prefs.mobility)],
      ['Longest walk', prefs.maxWalkMinutes ? `${prefs.maxWalkMinutes} minutes` : undefined],
    ]),
  );
  section(
    'Who you travel with',
    fields([
      ['Usually', labelOf(COMPANION_OPTIONS, prefs.companions)],
      ['Children’s ages', prefs.kidsAges?.length ? prefs.kidsAges.join(', ') : undefined],
    ]),
  );

  const memories = KIND_ORDER.flatMap((kind) => {
    const group = profile.memories.filter((m) => m.kind === kind);
    return group.length > 0 ? [`### ${KIND_LABELS[kind]}`, '', ...group.map(memoryLine), ''] : [];
  });
  section('Memories', memories.slice(0, -1), 'No memories saved.');

  section(
    'Taste scores (from -1, rather not, to 1, love it)',
    Object.entries(profile.affinities)
      .sort(([, a], [, b]) => b - a)
      .map(([key, score]) => `- ${md(key)}: ${score.toFixed(2)}`),
  );

  section('Learning', [`Noticing what you do is ${learning.enabled ? 'on' : 'off'}.`]);
  section(
    'Suggestions waiting for your OK',
    learning.waitingForApproval.map((m) => `- ${md(m.text)}${m.evidence ? ` (${md(m.evidence)})` : ''}`),
    'None.',
  );
  section(
    'Memories your recent choices argue against',
    profile.memories.filter((m) => learning.questionedMemoryIds.includes(m.id)).map((m) => `- ${md(m.text)}`),
    'None.',
  );
  section(
    'Turned down or deleted (kept so it is not suggested again)',
    learning.turnedDown.map((key) => `- ${md(key)}`),
    'None.',
  );
  section('Recent actions not yet learned from', learning.actionsNotYetLearnedFrom.map(signalLine), 'None.');
  return `${out.join('\n')}\n`;
}

export function downloadExport(format: 'markdown' | 'json', now = new Date()): void {
  const data = collectExport(now);
  const [content, type, extension] =
    format === 'json'
      ? [toJson(data), 'application/json', 'json']
      : [toMarkdown(data), 'text/markdown;charset=utf-8', 'md'];
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `cicerone-profile-${day(data.exportedAt)}.${extension}`;
  link.click();
  // some browsers read the blob after the click has returned
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
