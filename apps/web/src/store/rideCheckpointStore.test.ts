import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  clearRideCheckpoint,
  loadRideCheckpoint,
  saveRideCheckpoint,
} from './rideCheckpointStore.js';

function installMockLocalStorage() {
  const map = new Map<string, string>();
  const mock = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
  vi.stubGlobal('localStorage', mock);
  return map;
}

describe('rideCheckpointStore (localStorage fallback & validation)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('saves, loads, and clears valid ride checkpoints', async () => {
    installMockLocalStorage();
    const payload = {
      routeId: 'swiss-gotthard-tremola',
      routeName: 'St. Gotthard Pass',
      startedAtUnixMs: 1_750_000_000_000,
      samples: [
        { elapsedSec: 0, powerW: 200 },
        { elapsedSec: 1, powerW: 210 },
      ],
    };
    await saveRideCheckpoint(payload);
    const loaded = await loadRideCheckpoint<{ elapsedSec: number; powerW: number }>();
    expect(loaded).toEqual(payload);

    await clearRideCheckpoint();
    expect(await loadRideCheckpoint()).toBeNull();
  });

  it('rejects malformed or too-short checkpoint blobs', async () => {
    const store = installMockLocalStorage();
    store.set(
      'alpenride_unsaved_ride_v1',
      JSON.stringify({ routeId: 'x', routeName: 'y', startedAtUnixMs: 123, samples: [{ elapsedSec: 0 }] }),
    );
    expect(await loadRideCheckpoint()).toBeNull();

    store.set('alpenride_unsaved_ride_v1', '{not-valid-json');
    expect(await loadRideCheckpoint()).toBeNull();
  });
});
