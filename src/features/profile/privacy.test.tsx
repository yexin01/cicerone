import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS } from '../../../shared/api.ts';
import { Toaster } from '../../components/ui/index.ts';
import { useGenerationStore } from '../../lib/stores/generation.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { publicConfig, setupMswServer, url } from '../../test/msw/server.ts';
import { createTestQueryClient, resetDataLayer } from '../../test/msw/state.ts';
import { BRIEF_STORAGE_KEY, resetBriefStore, useBriefStore } from '../brief/store.ts';
import { resetChatStore, useChatStore } from '../chat/chatStore.ts';
import { CHAT_STORAGE_KEY } from '../chat/storage.ts';
import { reloadOnboardingState, readState } from '../onboarding/state.ts';
import { INBOX_STORAGE_KEY, useInboxStore } from '../import/inbox.ts';
import { keepText, readText } from '../landing/describedText.ts';
import { useInspireStore } from '../landing/inspireStore.ts';
import { RECENTS_STORAGE_KEY } from '../places/recents.ts';
import { loadDraft, saveDraft } from '../planner/draft.ts';
import { emptyDraft, isBlank } from '../planner/model.ts';
import { TODAY_STORAGE_KEY, resetTodayStore, useTodayStore } from '../today/store.ts';
import { useUnsaved } from './autosave.ts';
import { UNDO_MS, dropUndoDelete } from './deleteEverything.ts';
import { collectExport, toJson, toMarkdown } from './exportData.ts';
import { ProfilePage } from './ProfilePage.tsx';

const server = setupMswServer();

beforeEach(() => {
  resetDataLayer();
  resetChatStore();
  resetBriefStore();
  resetTodayStore();
  useInboxStore.getState().reload();
  reloadOnboardingState();
  dropUndoDelete();
  useUnsaved.setState({ fields: 0 });
  window.history.replaceState(null, '', '/profile');
  server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('demo'))));
});

afterEach(() => {
  vi.restoreAllMocks();
});

function open() {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <ProfilePage />
      <Toaster />
    </QueryClientProvider>,
  );
}

const state = () => useProfileStore.getState();
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const DELETE = 'Delete everything Cicerone knows about me';

const RECENTS = JSON.stringify({ destination: [{ name: 'Rome' }], place: [] });
const CHAT = JSON.stringify({
  version: 1,
  conversations: {
    'trip-1': {
      updatedAt: '2026-05-01T10:00:00.000Z',
      messages: [
        { id: 'm1', role: 'user', text: 'a private question', createdAt: '2026-05-01T10:00:00.000Z' },
      ],
    },
  },
});

/** A traveler with something of every kind. */
function fill() {
  state().updateProfile({
    displayName: 'Sam [admin](javascript:alert(1))',
    homeCity: 'Bologna',
    homeCurrency: 'EUR',
    interests: ['art'],
    preferences: {
      pace: 'relaxed',
      dietary: ['vegetarian'],
      mobility: 'wheelchair',
      companions: 'family',
      kidsAges: [4],
      loves: ['rooftop bars'],
      avoid: ['crowds'],
      notes: 'Trains over planes',
      language: 'it',
    },
    affinities: { 'street-food': 0.7 },
  });
  state().addMemory({ text: 'Likes markets', kind: 'like', source: 'feedback', evidence: 'Liked 3' });
  state().setSuggestions([
    {
      id: 's1',
      text: 'Enjoys gardens',
      kind: 'like',
      source: 'feedback',
      confidence: 0.8,
      createdAt: '2026-05-01T10:00:00.000Z',
    },
  ]);
  state().recordSignal({
    kind: 'removed',
    activity: { title: 'Casino', type: 'nightlife', tags: ['gambling'] },
    at: '2026-05-01T10:00:00.000Z',
  });
  state().addMemory({ text: 'Hates queues', kind: 'dislike' });
  const queues = state().profile.memories.find((m) => m.text === 'Hates queues');
  if (queues) state().removeMemory(queues.id);
  localStorage.setItem(CHAT_STORAGE_KEY, CHAT);
  localStorage.setItem(RECENTS_STORAGE_KEY, RECENTS);
  saveDraft({ ...emptyDraft(), destination: { name: 'Lisbon' }, notes: 'Our honeymoon' });
  keepText('Porto with my mother');
  useInspireStore.getState().ask({ vibes: ['Nature'], month: '', days: 4, budget: '', currency: null });
  localStorage.setItem('cicerone.profile.v2.corrupt', '{"old":true}');
  useInboxStore.getState().keep({
    id: 'w1',
    content: 'Grandmother said to try the bakery in Trastevere',
    type: 'text',
  });
  useBriefStore.getState().addItem('trip-1', 'Heart medication');
  useTodayStore.getState().setDone('trip-1', 'stop-visited', true);
}

const snapshot = () => {
  const { profile, suggestions, pendingSignals, rejected, contradicted } = state();
  // restoring is a change of its own, so only the time of it may differ
  return {
    profile: { ...profile, updatedAt: undefined },
    suggestions,
    pendingSignals,
    rejected,
    contradicted,
  };
};
const OTHER_KEYS = [
  CHAT_STORAGE_KEY,
  RECENTS_STORAGE_KEY,
  'cicerone.planner.v1',
  'cicerone.landing.v1',
  'cicerone.profile.v2.corrupt',
  INBOX_STORAGE_KEY,
  BRIEF_STORAGE_KEY,
  TODAY_STORAGE_KEY,
];

describe('download my data', () => {
  it('has all of the profile, and nothing that belongs to another feature', () => {
    fill();
    const data = collectExport(new Date('2026-06-01T12:00:00Z'));
    const json = toJson(data);
    const markdown = toMarkdown(data);

    expect(JSON.parse(json)).toMatchObject({
      app: 'Cicerone',
      format: 'cicerone-profile',
      exportedAt: '2026-06-01T12:00:00.000Z',
      profile: state().profile,
      learning: {
        enabled: true,
        waitingForApproval: state().suggestions,
        turnedDown: ['hates queues'],
        actionsNotYetLearnedFrom: state().pendingSignals,
      },
    });
    for (const words of [
      'Home city: Bologna',
      'Language: Italian',
      'Pace: Relaxed',
      'Interests: Art & Museums',
      'Loves: rooftop bars',
      'Food: Vegetarian',
      'Mobility and access: Wheelchair access',
      'Children’s ages: 4',
      'Likes markets (Learned from your edits and ratings; Liked 3; saved ',
      'street-food: 0.70',
      'Enjoys gardens',
      'hates queues',
      'Removed “Casino” (nightlife), tagged gambling on 2026-05-01',
    ]) {
      expect(markdown).toContain(words);
    }
    // the traveler's words cannot become a link in the document
    expect(markdown).toContain('Name: Sam \\[admin\\](javascript:alert(1))');
    for (const file of [json, markdown]) {
      expect(file).not.toContain('a private question');
      expect(file).not.toContain('Porto');
    }
  });

  it('downloads either file from the page', async () => {
    fill();
    const blobs: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return 'blob:export';
    });
    URL.revokeObjectURL = vi.fn();
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    open();
    await userEvent.click(button('Readable document'));
    await userEvent.click(button('JSON file'));

    expect(names).toEqual([
      expect.stringMatching(/^cicerone-profile-\d{4}-\d{2}-\d{2}\.md$/),
      expect.stringMatching(/^cicerone-profile-\d{4}-\d{2}-\d{2}\.json$/),
    ]);
    expect(await blobs[0]?.text()).toContain('# What Cicerone knows about you');
    expect(JSON.parse((await blobs[1]?.text()) ?? '')).toMatchObject({ format: 'cicerone-profile' });
  });
});

describe('data from a newer version of the app', () => {
  it('is not offered as a partial download, and can still be deleted', async () => {
    const newer = '{"version":99,"rev":1,"profile":{"displayName":"Sam"}}';
    localStorage.setItem('cicerone.profile.v2', newer);
    state().rehydrate();
    open();
    expect(button('JSON file')).toBeDisabled();
    expect(button('Readable document')).toBeDisabled();

    await userEvent.click(button(DELETE));
    await screen.findByRole('button', { name: 'Undo delete' });
    expect(localStorage.getItem('cicerone.profile.v2') ?? '').not.toContain('Sam');
    await userEvent.click(button('Undo delete'));
    expect(localStorage.getItem('cicerone.profile.v2')).toBe(newer);
  });
});

describe('delete everything', () => {
  it('leaves nothing behind', async () => {
    fill();
    open();
    await userEvent.click(button(DELETE));
    await screen.findByRole('button', { name: 'Undo delete' });

    expect(state().profile).toMatchObject({
      interests: [],
      preferences: {},
      memories: [],
      affinities: {},
      onboardingCompleted: true,
    });
    expect(state().profile.displayName).toBeUndefined();
    expect(state().profile.homeCity).toBeUndefined();
    expect(state()).toMatchObject({ suggestions: [], pendingSignals: [], rejected: [], contradicted: [] });
    for (const key of OTHER_KEYS)
      expect(localStorage.getItem(key) ?? '').not.toMatch(/private|Rome|Lisbon|Porto|old/);
    const everything = Object.keys(localStorage)
      .map((key) => localStorage.getItem(key))
      .join('\n');
    expect(everything).not.toMatch(/Bologna|markets|vegetarian|gardens|Casino|private question/i);
    expect(everything).not.toMatch(/Trastevere|medication|stop-visited/);
    // nothing lives on in memory to be written back by the next change
    expect(useInboxStore.getState().items).toEqual([]);
    useBriefStore.getState().addItem('trip-2', 'Sun hat');
    useTodayStore.getState().setDone('trip-2', 'other', true);
    expect(localStorage.getItem(BRIEF_STORAGE_KEY)).not.toMatch(/medication/);
    expect(localStorage.getItem(TODAY_STORAGE_KEY)).not.toMatch(/stop-visited/);
    expect(screen.getByRole('textbox', { name: 'Your name' })).toHaveValue('');
    expect(screen.getByRole('combobox', { name: 'Home city' })).toHaveValue('');
    expect(readState()).toMatchObject({ audience: 'returning', reviewNote: 'done' });
    // a second press would swap the way back for an empty one
    expect(button(DELETE)).toBeDisabled();
    // what is left says nothing about the traveler: a key that is new here has to be thought about
    expect(new Set(Object.keys(localStorage))).toEqual(
      new Set([
        BRIEF_STORAGE_KEY,
        CHAT_STORAGE_KEY,
        TODAY_STORAGE_KEY,
        'cicerone.onboarding.v1',
        'cicerone.profile.v2',
      ]),
    );
  });

  it('forgets what only this page remembers, also where nothing can be stored', async () => {
    fill();
    const failed = { input: { destination: 'Lisbon', notes: 'Our honeymoon' }, profile: state().profile };
    useGenerationStore.setState({ generation: { status: 'failed', request: failed } as never });
    const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    saveDraft({ ...emptyDraft(), destination: { name: 'Lisbon' }, notes: 'Our honeymoon' });
    open();
    await userEvent.click(button(DELETE));
    await screen.findByRole('button', { name: 'Undo delete' });
    refuse.mockRestore();

    expect(isBlank(loadDraft())).toBe(true);
    // both hold the profile, and would send it again
    expect(useInspireStore.getState().asked).toBeNull();
    expect(useGenerationStore.getState().generation).toBeNull();

    await userEvent.click(button('Undo delete'));
    expect(loadDraft()).toMatchObject({ destination: { name: 'Lisbon' }, notes: 'Our honeymoon' });
    expect(useInspireStore.getState().asked?.request.profile).toMatchObject({ homeCity: 'Bologna' });
    expect(useGenerationStore.getState().generation?.request).toBe(failed);
  });

  it('is taken back without touching what was started since', async () => {
    fill();
    open();
    await userEvent.click(button(DELETE));
    await screen.findByRole('button', { name: 'Undo delete' });
    saveDraft({ ...emptyDraft(), destination: { name: 'Oslo' } });
    keepText('Oslo in winter');
    await userEvent.click(button('Undo delete'));
    expect(loadDraft().destination.name).toBe('Oslo');
    expect(readText()).toBe('Oslo in winter');
    expect(state().profile.homeCity).toBe('Bologna');
  });

  it('can be taken back completely', async () => {
    fill();
    const before = snapshot();
    const stored = OTHER_KEYS.map((key) => localStorage.getItem(key));
    open();
    await userEvent.click(button(DELETE));
    await userEvent.click(await screen.findByRole('button', { name: 'Undo delete' }));

    expect(snapshot()).toEqual(before);
    // and it is what a reload would read back
    act(() => state().rehydrate());
    expect(snapshot()).toEqual(before);
    expect(OTHER_KEYS.map((key) => localStorage.getItem(key))).toEqual(stored);
    expect(await screen.findByText('Everything is back.')).toBeInTheDocument();
    expect(button(DELETE)).toBeEnabled();
    // the conversation is readable again where it is shown
    act(() => useChatStore.getState().load('trip-1'));
    expect(useChatStore.getState().threads['trip-1']).toHaveLength(1);
  });

  it('keeps the way back while the traveler looks elsewhere, then withdraws it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    fill();
    const view = open();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(button(DELETE));
    await screen.findByRole('button', { name: 'Undo delete' });
    view.unmount();
    open();
    expect(button('Undo delete')).toBeInTheDocument();
    expect(button(DELETE)).toBeDisabled();

    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS));
    expect(screen.queryByRole('button', { name: 'Undo delete' })).not.toBeInTheDocument();
    expect(button(DELETE)).toBeEnabled();
    act(() => void vi.runOnlyPendingTimers());
    vi.useRealTimers();
  });
});

describe('learning', () => {
  it('can be switched off, and what was waiting can be taken back', async () => {
    fill();
    const { suggestions, pendingSignals } = state();
    open();
    const privacy = within(screen.getByRole('region', { name: 'Privacy and data' }));
    await userEvent.click(privacy.getByRole('switch', { name: 'Learn from what I do' }));
    expect(state()).toMatchObject({ learningEnabled: false, suggestions: [], pendingSignals: [] });
    await userEvent.click(button('Undo'));
    expect(state()).toMatchObject({ learningEnabled: true, suggestions, pendingSignals });
  });

  it('shows what is waiting and can discard it, with the way back', async () => {
    fill();
    open();
    await userEvent.click(button('Actions waiting to be learned from (1)'));
    expect(screen.getByText(/Casino/)).toBeInTheDocument();
    await userEvent.click(button('Discard them'));
    expect(state().pendingSignals).toEqual([]);
    await userEvent.click(button('Undo'));
    expect(state().pendingSignals).toHaveLength(1);
  });
});

describe('the keyboard stays where the work is', () => {
  it('after removing a tag, a child or a preference', async () => {
    fill();
    state().updateProfile({ preferences: { budgetStyle: 'mid' } });
    open();
    await userEvent.click(button('Remove rooftop bars'));
    expect(screen.getByRole('group', { name: 'Interests' })).toHaveFocus();
    await userEvent.click(button('Remove child aged 4'));
    expect(screen.getByRole('group', { name: 'Children' })).toHaveFocus();
    await userEvent.click(button(/^No preference ?for pace$/));
    expect(screen.getByRole('radio', { name: 'Relaxed' })).toHaveFocus();
    await userEvent.click(button(/^No preference ?for budget$/));
    expect(screen.getByRole('radio', { name: 'Budget' })).toHaveFocus();
  });
});
