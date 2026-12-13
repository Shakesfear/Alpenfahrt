import { describe, expect, it } from 'vitest';
import {
  computeProfileScrubDistanceM,
  PROFILE_PAD_X,
  PROFILE_VIEW_WIDTH,
} from './ElevationProfile.js';

describe('ElevationProfile click/scrub coordinate mapping', () => {
  it('maps clicks at the very start, middle, and very end of the SVG accurately across [0, totalDistanceM]', () => {
    const rectLeft = 100;
    const rectWidth = 432;
    const totalD = 33_700;

    // Click at very left edge (0%) -> 0 m
    expect(computeProfileScrubDistanceM(rectLeft, rectLeft, rectWidth, totalD)).toBe(0);

    // Click at exact center (50%) -> exact half route
    expect(
      computeProfileScrubDistanceM(rectLeft + rectWidth * 0.5, rectLeft, rectWidth, totalD),
    ).toBeCloseTo(totalD * 0.5, 3);

    // Click right at the very end of the drawn curve (width - padX) -> 100% (33,700 m, NOT 99%!)
    const endCurveClientX =
      rectLeft + ((PROFILE_VIEW_WIDTH - PROFILE_PAD_X) / PROFILE_VIEW_WIDTH) * rectWidth;
    expect(computeProfileScrubDistanceM(endCurveClientX, rectLeft, rectWidth, totalD)).toBeCloseTo(
      totalD,
      3,
    );

    // Click inside right padding margin right at rectRight -> clamps cleanly to totalDistanceM
    expect(computeProfileScrubDistanceM(rectLeft + rectWidth, rectLeft, rectWidth, totalD)).toBe(
      totalD,
    );
  });
});
