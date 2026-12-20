import { useEffect } from 'react';

export interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: 'release', listener: () => void) => void;
  removeEventListener?: (type: 'release', listener: () => void) => void;
}

export interface WakeLockHost {
  requestWakeLock: () => Promise<WakeLockSentinelLike>;
  isVisible: () => boolean;
  addListener: (target: 'document' | 'window', event: string, fn: () => void) => void;
  removeListener: (target: 'document' | 'window', event: string, fn: () => void) => void;
  setIntervalFn?: (fn: () => void, ms: number) => unknown;
  clearIntervalFn?: (id: unknown) => void;
}

/**
 * Starts a Screen Wake Lock controller that keeps the display awake whenever visible
 * and reacquires after visibility changes, fullscreen toggles, OS releases, or gestures.
 * Returns a dispose function that releases any active sentinel.
 */
export function startScreenWakeLock(host: WakeLockHost): () => void {
  let cancelled = false;
  let inFlight = false;
  let sentinel: WakeLockSentinelLike | null = null;

  const handleRelease = () => {
    sentinel = null;
    if (!cancelled && host.isVisible()) {
      void acquire();
    }
  };

  const acquire = async () => {
    if (cancelled || inFlight || !host.isVisible()) return;
    if (sentinel && !sentinel.released) return;
    inFlight = true;
    try {
      const next = await host.requestWakeLock();
      if (cancelled) {
        void next.release().catch(() => {});
        return;
      }
      sentinel = next;
      sentinel.addEventListener?.('release', handleRelease);
    } catch {
      // Browser may require a user gesture or battery-saver policy; retry on gesture/visibility/interval.
    } finally {
      inFlight = false;
    }
  };

  const onVisibilityOrFullscreen = () => {
    if (host.isVisible()) {
      void acquire();
    }
  };

  const onUserGesture = () => {
    if (!sentinel || sentinel.released) {
      void acquire();
    }
  };

  void acquire();
  host.addListener('document', 'visibilitychange', onVisibilityOrFullscreen);
  host.addListener('document', 'fullscreenchange', onVisibilityOrFullscreen);
  host.addListener('window', 'pointerdown', onUserGesture);
  host.addListener('window', 'keydown', onUserGesture);

  const setInt = host.setIntervalFn ?? ((fn, ms) => globalThis.setInterval(fn, ms));
  const clearInt = host.clearIntervalFn ?? ((id) => globalThis.clearInterval(id as ReturnType<typeof setInterval>));
  const renewTimer = setInt(() => {
    if (host.isVisible() && (!sentinel || sentinel.released)) {
      void acquire();
    }
  }, 30_000);

  return () => {
    cancelled = true;
    clearInt(renewTimer);
    host.removeListener('document', 'visibilitychange', onVisibilityOrFullscreen);
    host.removeListener('document', 'fullscreenchange', onVisibilityOrFullscreen);
    host.removeListener('window', 'pointerdown', onUserGesture);
    host.removeListener('window', 'keydown', onUserGesture);
    if (sentinel) {
      sentinel.removeEventListener?.('release', handleRelease);
      const toRelease = sentinel;
      sentinel = null;
      void toRelease.release().catch(() => {});
    }
  };
}

interface NavigatorWithWakeLock {
  wakeLock?: {
    request: (type: 'screen') => Promise<WakeLockSentinelLike>;
  };
}

/**
 * Keeps the rider's display awake (preventing OS screensaver and display sleep, just like Zwift)
 * using the W3C Screen Wake Lock API whenever the app tab is visible.
 */
export function useScreenWakeLock(enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    if (typeof navigator === 'undefined' || typeof document === 'undefined' || typeof window === 'undefined') {
      return;
    }

    const nav = navigator as Navigator & NavigatorWithWakeLock;
    if (!nav.wakeLock || typeof nav.wakeLock.request !== 'function') return;

    return startScreenWakeLock({
      requestWakeLock: () => nav.wakeLock!.request('screen'),
      isVisible: () => document.visibilityState === 'visible',
      addListener: (target, event, fn) => {
        if (target === 'document') {
          document.addEventListener(event, fn);
        } else {
          window.addEventListener(event, fn, { passive: true });
        }
      },
      removeListener: (target, event, fn) => {
        if (target === 'document') {
          document.removeEventListener(event, fn);
        } else {
          window.removeEventListener(event, fn);
        }
      },
      setIntervalFn: (fn, ms) => window.setInterval(fn, ms),
      clearIntervalFn: (id) => window.clearInterval(id as number),
    });
  }, [enabled]);
}
