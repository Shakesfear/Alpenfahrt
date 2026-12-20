import { describe, expect, it } from 'vitest';
import { pickDefaultRouteId, useRideStore } from './rideStore.js';

describe('rideStore defaults & default route selection', () => {
  it('defaults renderEngine to UE5 Unreal mode', () => {
    expect(useRideStore.getState().renderEngine).toBe('ue5');
  });

  it('prefers the most recent matching saved ride, newer local selection, or Gotthard fallback', () => {
    const routes = [
      { id: 'swiss-gotthard-tremola' },
      { id: 'route-abend' },
      { id: 'route-zurich' },
    ];

    // No saved rides or local pref -> falls back to Gotthard
    expect(pickDefaultRouteId(routes, null, [])).toBe('swiss-gotthard-tremola');

    // Fresh browser with saved ride -> picks latest available saved ride (ignoring unavailable Strava IDs)
    expect(
      pickDefaultRouteId(routes, null, [
        { routeId: 'strava-unlinked-999', startedAtUnixMs: 5000 },
        { routeId: 'route-abend', startedAtUnixMs: 3000 },
        { routeId: 'route-zurich', startedAtUnixMs: 1000 },
      ]),
    ).toBe('route-abend');

    // Newer saved ride beats older local selection
    expect(
      pickDefaultRouteId(
        routes,
        { routeId: 'route-zurich', savedAtUnixMs: 2000 },
        [{ routeId: 'route-abend', startedAtUnixMs: 3000 }],
      ),
    ).toBe('route-abend');

    // Newer explicit local selection beats older saved ride
    expect(
      pickDefaultRouteId(
        routes,
        { routeId: 'route-zurich', savedAtUnixMs: 4000 },
        [{ routeId: 'route-abend', startedAtUnixMs: 3000 }],
      ),
    ).toBe('route-zurich');
  });
});
