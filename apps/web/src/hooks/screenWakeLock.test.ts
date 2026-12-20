import { describe, expect, it, vi } from 'vitest';
import { startScreenWakeLock, type WakeLockSentinelLike } from './useScreenWakeLock.js';

describe('startScreenWakeLock', () => {
  it('requests a screen wake lock, reacquires on OS release and visibility change, and releases on dispose', async () => {
    let visible = true;
    const listeners = new Map<string, Set<() => void>>();
    const emit = (target: string, event: string) => {
      listeners.get(`${target}:${event}`)?.forEach((fn) => fn());
    };

    const releaseMock = vi.fn().mockResolvedValue(undefined);
    const releaseHandlers: Array<() => void> = [];
    const sentinel: WakeLockSentinelLike = {
      released: false,
      release: releaseMock,
      addEventListener: (_type, fn) => {
        releaseHandlers.push(fn);
      },
      removeEventListener: (_type, fn) => {
        const idx = releaseHandlers.indexOf(fn);
        if (idx >= 0) releaseHandlers.splice(idx, 1);
      },
    };
    const requestWakeLock = vi.fn().mockResolvedValue(sentinel);

    const dispose = startScreenWakeLock({
      requestWakeLock,
      isVisible: () => visible,
      addListener: (target, event, fn) => {
        const key = `${target}:${event}`;
        if (!listeners.has(key)) listeners.set(key, new Set());
        listeners.get(key)!.add(fn);
      },
      removeListener: (target, event, fn) => {
        listeners.get(`${target}:${event}`)?.delete(fn);
      },
      setIntervalFn: () => 1,
      clearIntervalFn: () => {},
    });

    await Promise.resolve();
    expect(requestWakeLock).toHaveBeenCalledTimes(1);

    // Simulate OS dropping the wake lock while visible -> auto-reacquire
    sentinel.released = true;
    for (const fn of [...releaseHandlers]) fn();
    await Promise.resolve();
    expect(requestWakeLock).toHaveBeenCalledTimes(2);

    // Simulate tab hidden -> visible after fullscreen/tab switch
    sentinel.released = true;
    visible = false;
    emit('document', 'visibilitychange');
    await Promise.resolve();
    expect(requestWakeLock).toHaveBeenCalledTimes(2);

    visible = true;
    sentinel.released = false;
    // Mark released so visibilitychange reacquires
    sentinel.released = true;
    emit('document', 'visibilitychange');
    await Promise.resolve();
    expect(requestWakeLock).toHaveBeenCalledTimes(3);

    dispose();
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });
});
