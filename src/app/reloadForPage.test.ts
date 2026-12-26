import { act, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useImportJobs } from '../features/import/jobs.ts';
import { useGenerationStore } from '../lib/stores/generation.ts';
import { PlanningGuard } from './PlanningGuard.tsx';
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
  useImportJobs.getState().reset();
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
    render(createElement(PlanningGuard));
    act(() =>
      useGenerationStore.setState({
        refinements: { rome: { status: 'running' } },
      } as unknown as Partial<ReturnType<typeof useGenerationStore.getState>>),
    );
    await expect(reloadForPage(gone)).rejects.toBe(gone);
    expect(reload).not.toHaveBeenCalled();
  });

  it('does not throw away what an import found before it was saved', async () => {
    const [id = ''] = useImportJobs.getState().add('inbox', [{ kind: 'text', text: 'Pantheon, Rome' }]).ids;
    const refused = reloadForPage(gone);
    expect(reload).not.toHaveBeenCalled();
    await expect(refused).rejects.toBe(gone);
    useImportJobs.getState().discard(id);
    void reloadForPage(gone);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('shows the error where the browser keeps no storage', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    await expect(reloadForPage(gone)).rejects.toBe(gone);
    expect(reload).not.toHaveBeenCalled();
  });
});
