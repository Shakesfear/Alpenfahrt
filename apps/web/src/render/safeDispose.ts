/**
 * Safely calls `.dispose()` on Three.js geometries, materials, textures, or renderers.
 * Guards against Three.js 0.174.0 WebGPUAttributeUtils `destroyAttribute` throwing
 * `Cannot read properties of undefined (reading 'destroy')` when a route is switched
 * before newly created GPU buffers have completed their first upload.
 */
export function safeDispose(resource: { dispose?: () => void } | null | undefined): void {
  if (!resource || typeof resource.dispose !== 'function') return;
  try {
    resource.dispose();
  } catch {
    // Ignore Three.js 0.174 WebGPU uninitialized-buffer destroy race on rapid route switches
  }
}

export function safeCall(fn: () => void): void {
  try {
    fn();
  } catch {
    // Prevent stale-resource teardown from aborting a new route load
  }
}
