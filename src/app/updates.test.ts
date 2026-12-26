import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchForUpdate } from './updates.ts';

class FakeWorker extends EventTarget {
  state = 'installing';
  postMessage = vi.fn();
  become(state: string) {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}

class FakeRegistration extends EventTarget {
  waiting: FakeWorker | null = null;
  installing: FakeWorker | null = null;
  update = vi.fn(() => Promise.resolve());
  /** The browser has found another build and is downloading it. */
  find() {
    this.installing = new FakeWorker();
    this.dispatchEvent(new Event('updatefound'));
    return this.installing;
  }
}

class FakeContainer extends EventTarget {
  controller: object | null = {};
  registration = new FakeRegistration();
  register = vi.fn(() => Promise.resolve(this.registration));
}

const settled = () => new Promise((resolve) => setTimeout(resolve));
let stop: (() => void) | undefined;

async function setup(prepare?: (workers: FakeContainer) => void) {
  const workers = new FakeContainer();
  prepare?.(workers);
  const onReady = vi.fn<(reload: () => void) => void>();
  stop = watchForUpdate(workers as unknown as ServiceWorkerContainer, onReady);
  await settled();
  return { workers, registration: workers.registration, onReady };
}

const reload = vi.fn();
beforeEach(() => {
  reload.mockReset();
  vi.stubGlobal('location', { ...window.location, reload });
});
afterEach(() => stop?.());

describe('watchForUpdate', () => {
  it('says nothing on the first visit, when the worker replaces nothing', async () => {
    const { registration, onReady } = await setup((w) => (w.controller = null));
    registration.find().become('installed');
    expect(onReady).not.toHaveBeenCalled();
  });

  it.each([
    [
      'found while the app is open',
      undefined,
      (r: FakeRegistration) => {
        const worker = r.find();
        worker.become('installed');
        return worker;
      },
    ],
    [
      'being downloaded when the app starts',
      (w: FakeContainer) => void (w.registration.installing = new FakeWorker()),
      (r: FakeRegistration) => {
        r.installing?.become('installed');
        return r.installing;
      },
    ],
    [
      'waiting since the last visit',
      (w: FakeContainer) => {
        w.registration.waiting = new FakeWorker();
        w.registration.waiting.state = 'installed';
      },
      (r: FakeRegistration) => r.waiting,
    ],
  ])('offers a build %s and reloads once it is in charge', async (_when, prepare, arrive) => {
    const { workers, registration, onReady } = await setup(prepare);
    const worker = arrive(registration);
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(worker?.postMessage).not.toHaveBeenCalled();

    onReady.mock.calls[0]?.[0]();
    expect(worker?.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(reload).not.toHaveBeenCalled();
    workers.dispatchEvent(new Event('controllerchange'));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('just reloads when another tab has already switched', async () => {
    const { workers, registration, onReady } = await setup();
    const worker = registration.find();
    worker.become('installed');
    worker.become('activated');
    workers.dispatchEvent(new Event('controllerchange'));
    expect(reload).not.toHaveBeenCalled(); // this tab may be in the middle of something
    onReady.mock.calls[0]?.[0]();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('looks for a new build when a tab is used again after an hour', async () => {
    const { registration } = await setup();
    const now = vi.spyOn(Date, 'now');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(registration.update).not.toHaveBeenCalled();
    now.mockReturnValue(new Date().getTime() + 61 * 60_000);
    document.dispatchEvent(new Event('visibilitychange'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(registration.update).toHaveBeenCalledTimes(1);
  });

  it('does without a worker where the browser refuses one', async () => {
    const { onReady } = await setup((w) => w.register.mockRejectedValue(new Error('SecurityError')));
    expect(onReady).not.toHaveBeenCalled();
  });
});
