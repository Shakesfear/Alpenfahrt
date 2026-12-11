/**
 * Pure geometry helpers for Swiss MVT water polygon extraction, tile-boundary
 * clipping (removing 16px MVT overlap buffers), and terrain-surface height
 * resolution for flat Swiss lakes/reservoirs and sloped alpine rivers.
 */

export interface Point2D {
  x: number;
  y: number;
}

export interface ClippedMvtWaterPolygon {
  outer: Point2D[];
  holes: Point2D[][];
}

/**
 * Signed area * 2 using the shoelace formula in MVT tile pixel coordinates
 * (x right, y down).
 * Per MVT 2.1, clockwise exterior rings have negative area and counter-clockwise
 * interior holes (islands) have positive area under `(x2 - x1) * (y2 + y1)`.
 */
export function ringSignedArea2(ring: readonly Point2D[]): number {
  if (ring.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    sum += (b.x - a.x) * (b.y + a.y);
  }
  return sum;
}

/**
 * Sutherland-Hodgman 2D polygon clipping against `[0, extent] x [0, extent]`.
 * Removes swisstopo MVT buffer overhang (typically -16..4112) so adjacent tiles
 * meet cleanly along the exact tile edge without overlapping double-drawn water.
 */
export function clipPolygonToSquare(
  ring: readonly Point2D[],
  extent: number,
  pad = 0,
): Point2D[] {
  let pts: Point2D[] = ring.map((p) => ({ x: p.x, y: p.y }));
  if (pts.length > 1) {
    const first = pts[0]!;
    const last = pts[pts.length - 1]!;
    if (first.x === last.x && first.y === last.y) {
      pts.pop();
    }
  }
  if (pts.length < 3) return [];

  const minB = -pad;
  const maxB = extent + pad;

  const clipEdge = (
    input: readonly Point2D[],
    inside: (p: Point2D) => boolean,
    intersect: (a: Point2D, b: Point2D) => Point2D,
  ): Point2D[] => {
    if (input.length === 0) return [];
    const output: Point2D[] = [];
    let prev = input[input.length - 1]!;
    let prevIn = inside(prev);
    for (let i = 0; i < input.length; i++) {
      const curr = input[i]!;
      const currIn = inside(curr);
      if (currIn) {
        if (!prevIn) output.push(intersect(prev, curr));
        output.push(curr);
      } else if (prevIn) {
        output.push(intersect(prev, curr));
      }
      prev = curr;
      prevIn = currIn;
    }
    return output;
  };

  // Left: x >= minB
  pts = clipEdge(
    pts,
    (p) => p.x >= minB,
    (a, b) => {
      const t = (minB - a.x) / (b.x - a.x || 1e-9);
      return { x: minB, y: a.y + t * (b.y - a.y) };
    },
  );
  // Right: x <= maxB
  pts = clipEdge(
    pts,
    (p) => p.x <= maxB,
    (a, b) => {
      const t = (maxB - a.x) / (b.x - a.x || 1e-9);
      return { x: maxB, y: a.y + t * (b.y - a.y) };
    },
  );
  // Top: y >= minB
  pts = clipEdge(
    pts,
    (p) => p.y >= minB,
    (a, b) => {
      const t = (minB - a.y) / (b.y - a.y || 1e-9);
      return { x: a.x + t * (b.x - a.x), y: minB };
    },
  );
  // Bottom: y <= maxB
  pts = clipEdge(
    pts,
    (p) => p.y <= maxB,
    (a, b) => {
      const t = (maxB - a.y) / (b.y - a.y || 1e-9);
      return { x: a.x + t * (b.x - a.x), y: maxB };
    },
  );

  // Deduplicate consecutive identical points
  const clean: Point2D[] = [];
  for (const p of pts) {
    const prev = clean[clean.length - 1];
    if (!prev || Math.abs(p.x - prev.x) > 1e-4 || Math.abs(p.y - prev.y) > 1e-4) {
      clean.push(p);
    }
  }
  if (clean.length >= 2) {
    const first = clean[0]!;
    const last = clean[clean.length - 1]!;
    if (Math.abs(first.x - last.x) <= 1e-4 && Math.abs(first.y - last.y) <= 1e-4) {
      clean.pop();
    }
  }
  return clean.length >= 3 ? clean : [];
}

/**
 * Classifies an MVT polygon/multipolygon ring list into `{ outer, holes }` groups
 * per MVT 2.1 winding order and clips every ring cleanly to `[0, extent]`.
 */
export function extractMvtWaterPolygons(
  rings: ReadonlyArray<ReadonlyArray<Point2D>>,
  extent: number,
  minAreaPx2 = 24,
): ClippedMvtWaterPolygon[] {
  const result: ClippedMvtWaterPolygon[] = [];
  let current: ClippedMvtWaterPolygon | null = null;

  for (const rawRing of rings) {
    if (rawRing.length < 4) continue;
    const area2 = ringSignedArea2(rawRing);
    if (Math.abs(area2) < minAreaPx2 * 2) continue;

    if (area2 < 0) {
      // Exterior ring starts a new polygon (2px pad seals tile-edge cracks on opaque water)
      const clipped = clipPolygonToSquare(rawRing, extent, 2);
      if (clipped.length >= 3 && Math.abs(ringSignedArea2(clipped)) >= minAreaPx2 * 2) {
        current = { outer: clipped, holes: [] };
        result.push(current);
      } else {
        current = null;
      }
    } else if (current) {
      // Interior hole (island) attached to current exterior ring
      const clippedHole = clipPolygonToSquare(rawRing, extent, 0);
      if (clippedHole.length >= 3 && Math.abs(ringSignedArea2(clippedHole)) >= minAreaPx2 * 2) {
        current.holes.push(clippedHole);
      }
    }
  }

  return result;
}

/**
 * Standard ray-casting even-odd point-in-polygon test in 2D `(x, z)` space.
 */
export function pointInRing2D(
  px: number,
  pz: number,
  ring: ReadonlyArray<readonly [number, number]>,
): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0];
    const zi = ring[i]![1];
    const xj = ring[j]![0];
    const zj = ring[j]![1];
    const intersect =
      zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Computes a robust water-plane height from interior terrain elevation samples
 * of a flat Swiss lake / reservoir (e.g. Klingnauer Stausee, alpine tarns).
 * Returns `{ flatY, isFlat }`:
 *  - When `p85 - p15 <= 1.4 m`, the body is a flat lake/reservoir whose surface
 *    sits `0.24 m` above the 60th percentile of interior `swissALTI3D` heights
 *    (capped at `p15 + 0.55 m`), keeping it cleanly above lakebed quantization
 *    while allowing banks and islands to rise naturally out of the water.
 *  - Otherwise, it is a sloped river that should follow local valley terrain.
 */
export function resolveWaterBodyHeight(interiorSamples: readonly number[]): {
  flatY: number;
  isFlat: boolean;
} | null {
  if (interiorSamples.length === 0) return null;
  const sorted = [...interiorSamples].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))]!;
  const p15 = at(0.15);
  const p60 = at(0.6);
  const p85 = at(0.85);
  const spread = p85 - p15;
  const isFlat = spread <= 1.4;
  const flatY = Math.min(p60 + 0.24, p15 + 0.55);
  return { flatY, isFlat };
}
