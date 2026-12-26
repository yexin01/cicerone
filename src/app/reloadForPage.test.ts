import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGenerationStore } from '../lib/stores/generation.ts';
import { reloadForPage } from './reloadForPage.ts';

const gone = new TypeError('Failed to fetch dynamically imported module: /assets/TripsPage-old.js');
const reload = vi.fn();

beforeEach(() => {
  sessionStorage.clear();
  reload.mockClear();
  vi.stubGlobal('location', { ...window.location, reload });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useGenerationStore.setState({ refinements: {} });
});

describe('reloadForPage', () => {
  it('loads the new build at the address that was asked for, and does not go round in circles', async () => {
    void reloadForPage(gone);
    expect(reload).toHaveBeenCalledTimes(1);
    await expect(reloadForPage(gone)).rejects.toBe(gone);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('leaves the page alone without a connection', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await expect(reloadForPage(gone)).rejects.toBe(gone);
    expect(reload).not.toHaveBeenCalled();
  });

  it('does not throw away a plan that is being made', async () => {
    useGenerationStore.setState({
      refinements: { rome: { status: 'running' } },
    } as unknown as Partial<ReturnType<typeof useGenerationStore.getState>>);
    await expect(reloadForPage(gone)).rejects.toBe(gone);
    expect(reload).not.toHaveBeenCalled();
  });

  it('shows the error where the browser keeps no storage', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    await expect(reloadForPage(gone)).rejects.toBe(gone);
    expect(reload).not.toHaveBeenCalled();
  });
});
