/** An in-memory stand-in for the database, behaving as the migrations do. For tests only. */

import { RemoteError } from '../sync/remote.ts';
import type { ProfileRow, RemoteStore, TripDoc, TripUpload } from '../sync/remote.ts';

export type FakeRow = TripDoc & { userId: string };

type Method = keyof RemoteStore;

export class FakeCloud {
  readonly rows = new Map<string, FakeRow>();
  readonly profiles = new Map<string, ProfileRow>();
  /** Every call, in order, as `user method`. */
  readonly calls: string[] = [];
  /** Every document sent, as JSON, for checking what leaves the browser. */
  readonly sent: string[] = [];
  /** Makes a method fail until removed. */
  readonly failures = new Map<Method, RemoteError>();
  /** Methods whose work is done, but whose answer never reaches the browser, until removed. */
  readonly answersLost = new Set<Method>();
  /** Rows the server refuses to take, by trip id. */
  readonly refused = new Set<string>();
  /** How many trips fit into an account. */
  room = Infinity;
  /** The migrations have not been run: the table has no versions and nothing may be written to it. */
  outdated = false;
  offline = false;
  private ticks = 0;

  stamp(): string {
    this.ticks += 1;
    return new Date(Date.UTC(2026, 0, 1) + this.ticks * 1000).toISOString().replace('Z', '123+00:00');
  }

  /** A row as the first version of the app wrote it. */
  legacy(userId: string, id: string, data: unknown, createdAt = '2025-12-01T10:00:00+00:00'): void {
    const destination =
      data && typeof data === 'object' && 'destination' in data ? String(data.destination) : '';
    this.rows.set(id, {
      userId,
      rowId: id,
      clientId: null,
      version: this.stamp(),
      deletedAt: null,
      archived: false,
      schemaVersion: 1,
      shareToken: null,
      destination,
      data,
      createdAt,
    });
  }

  live(userId: string): FakeRow[] {
    return [...this.rows.values()].filter((r) => r.userId === userId && r.deletedAt === null);
  }

  writes(): string[] {
    return this.calls.filter((c) => /insert|update|delete|purge/.test(c));
  }

  forUser(userId: string): RemoteStore {
    const run = <T>(method: Method, action: () => T): Promise<T> => {
      this.calls.push(`${userId} ${method}`);
      if (this.offline) return Promise.reject(new RemoteError('offline', 'No connection.'));
      const failure = this.failures.get(method);
      if (failure) return Promise.reject(failure);
      try {
        const answer = action();
        if (this.answersLost.has(method)) throw new RemoteError('offline', 'The answer was lost.');
        return Promise.resolve(answer);
      } catch (error) {
        return Promise.reject(error as Error);
      }
    };
    const mine = (rowId: string) => {
      const row = this.rows.get(rowId);
      return row?.userId === userId ? row : undefined;
    };
    /** What the database holds afterwards. Like jsonb, it refuses a NUL and half an emoji. */
    const stored = (data: unknown) => {
      const json = JSON.stringify(data);
      if (/(?<!\\)(\\\\)*\\u(0000|d[89a-f])/.test(json)) throw new RemoteError('rejected', 'Refused.');
      return JSON.parse(json) as unknown;
    };
    const take = (clientId: string, upload: TripUpload) => {
      this.sent.push(JSON.stringify(upload.data));
      if (this.refused.has(clientId)) throw new RemoteError('rejected', 'Refused.');
      return stored(upload.data);
    };

    return {
      readOnly: () => this.outdated,
      listTrips: () =>
        run('listTrips', () =>
          [...this.rows.values()]
            .filter((r) => r.userId === userId)
            .map(
              ({ rowId, clientId, version, deletedAt, archived, schemaVersion, shareToken, createdAt }) => ({
                rowId,
                clientId,
                version: this.outdated ? `first:${createdAt}` : version,
                deletedAt,
                archived,
                schemaVersion,
                shareToken,
              }),
            ),
        ),
      getTrips: (rowIds) => run('getTrips', () => rowIds.flatMap((id) => structuredClone(mine(id) ?? []))),
      insertTrip: (rowId, clientId, upload) =>
        run('insertTrip', () => {
          const taken = [...this.rows.values()].some((r) => r.userId === userId && r.clientId === clientId);
          if (taken || this.rows.has(rowId)) return null;
          const data = take(clientId, upload);
          if (this.live(userId).length >= this.room) throw new RemoteError('rejected', 'Full.', 'space');
          const version = this.stamp();
          this.rows.set(rowId, {
            userId,
            rowId,
            clientId,
            version,
            deletedAt: null,
            archived: upload.archived,
            schemaVersion: 2,
            shareToken: null,
            destination: upload.destination,
            data,
            createdAt: version,
          });
          return version;
        }),
      updateTrip: (rowId, version, upload) =>
        run('updateTrip', () => {
          const row = mine(rowId);
          if (!row || row.version !== version) return null;
          const data = take(row.clientId ?? rowId, upload);
          Object.assign(row, {
            data,
            destination: upload.destination,
            archived: upload.archived,
            deletedAt: null,
            schemaVersion: 2,
            version: this.stamp(),
          });
          return row.version;
        }),
      deleteTrip: (rowId, version, deletedAt) =>
        run('deleteTrip', () => {
          const row = mine(rowId);
          if (!row || row.version !== version) return null;
          Object.assign(row, {
            data: {},
            destination: '',
            deletedAt,
            shareToken: null,
            version: this.stamp(),
          });
          return row.version;
        }),
      getProfile: () => run('getProfile', () => structuredClone(this.profiles.get(userId) ?? null)),
      insertProfile: (profile) =>
        run('insertProfile', () => {
          if (this.profiles.has(userId)) return null;
          const version = this.stamp();
          this.profiles.set(userId, { data: stored(profile), version });
          return version;
        }),
      updateProfile: (version, profile) =>
        run('updateProfile', () => {
          if (this.profiles.get(userId)?.version !== version) return null;
          const next = this.stamp();
          this.profiles.set(userId, { data: stored(profile), version: next });
          return next;
        }),
      purge: () =>
        run('purge', () => {
          for (const [id, row] of this.rows) if (row.userId === userId) this.rows.delete(id);
          this.profiles.delete(userId);
        }),
    };
  }
}
