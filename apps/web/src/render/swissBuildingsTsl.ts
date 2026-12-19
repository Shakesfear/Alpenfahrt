import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  abs,
  attribute,
  cameraPosition,
  clamp,
  cos,
  cross,
  dFdx,
  dFdy,
  dot,
  exp,
  float,
  floor,
  Fn,
  fract,
  If,
  length,
  max,
  min,
  mix,
  mod,
  normalWorld,
  normalize,
  positionWorld,
  select,
  sign,
  sin,
  smoothstep,
  step,
  texture,
  transformNormalToView,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { SHARED_AERIAL_UNIFORMS } from './aerialPerspective.js';
import {
  createInPlaceScannedTexture,
  isKtx2SupportReady,
  loadOptionalKtx2Texture,
  SCANNED_KTX2_URLS,
  SCANNED_PBR_URLS,
} from './scannedPbrAssets.js';

const buildingKtx2Upgraders = new WeakMap<THREE.Material, () => Promise<number>>();

/**
 * Atomically upgrades a SwissBuildings3D material's roof & stucco TextureNodes to
 * hardware-compressed 1024x1024 KTX2 UASTC textures (zero shader recompile, JPG fallback retained).
 */
export function upgradeSwissBuildingsTexturesToKtx2(
  mat: THREE.Material | null,
): Promise<number> {
  if (!mat) return Promise.resolve(0);
  const upgrader = buildingKtx2Upgraders.get(mat);
  return upgrader ? upgrader() : Promise.resolve(0);
}

export interface SwissBuildingsTslUniforms {
  uOriginElevationM: ReturnType<typeof uniform<number>>;
  uWindowGlow: ReturnType<typeof uniform<number>>;
  uWetness: ReturnType<typeof uniform<number>>;
}

const bHash21Tsl = Fn(([pIn]: [ReturnType<typeof vec2>]) => {
  const p = fract(pIn.mul(vec2(127.1, 311.7))).toVar();
  p.addAssign(dot(p, p.add(34.23)));
  return fract(p.x.mul(p.y));
});

const bNoiseTsl = Fn(([p]: [ReturnType<typeof vec2>]) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
  return mix(
    mix(bHash21Tsl(i), bHash21Tsl(i.add(vec2(1.0, 0.0))), u.x),
    mix(bHash21Tsl(i.add(vec2(0.0, 1.0))), bHash21Tsl(i.add(vec2(1.0, 1.0))), u.x),
    u.y,
  );
});

/**
 * Native WebGPU / TSL Triplanar Swiss Architectural PBR Material applied to real
 * `swissBUILDINGS3D` meshes:
 * - Razor-sharp flat per-face roof vs. wall separation (no tiles bleeding onto gables)
 * - Scalloped terracotta & alpine slate roofs with weathered moss streaks & normal relief
 * - Per-building cohesive alpine timber chalet / village stucco / stone facades (`aBldgId`)
 * - Centered integer Swiss window bays (`aWallBounds`) with shutters, sills, doors &
 *   ray-casted 3D Parallax Interior Mapping rooms + warm evening interior glow!
 */
export function createSwissBuildings3DMaterial(
  uniforms: SwissBuildingsTslUniforms,
): MeshStandardNodeMaterial {
  const mat = new MeshStandardNodeMaterial({
    color: 0xffffff,
    roughness: 0.85,
    metalness: 0.04,
  });

  const aBldgId = attribute('aBldgId', 'float');
  const aWallBounds = attribute('aWallBounds', 'vec4');

  // Real CC0 Poly Haven photo-scanned terracotta roof tiles & Swiss white stucco micro-detail
  const scannedRoofTex = createInPlaceScannedTexture(SCANNED_PBR_URLS.roofDiff, {
    size: 512,
    srgb: true,
    fallbackFill: '#964a2d',
  });
  const scannedStuccoTex = createInPlaceScannedTexture(SCANNED_PBR_URLS.stuccoDiff, {
    size: 512,
    srgb: true,
    fallbackFill: '#e8e6e1',
  });
  const roofTexNode = texture(scannedRoofTex);
  const stuccoTexNode = texture(scannedStuccoTex);
  const ktx2Owned: THREE.CompressedTexture[] = [];
  let matDisposed = false;
  let ktx2Started = false;

  // Evaluate the full architectural surface once in a single TSL Fn returning packed data:
  // Actually compute shared outputs cleanly via one structured TSL shader graph!
  const evalBuilding = Fn(() => {
    const dpdx = dFdx(positionWorld);
    const dpdy = dFdy(positionWorld);
    const faceCross = cross(dpdx, dpdy);
    const faceCrossLen = length(faceCross);
    const faceN = select(
      faceCrossLen.greaterThan(0.000001),
      faceCross.div(max(faceCrossLen, float(0.000001))),
      normalize(normalWorld.add(vec3(0.0, 0.00001, 0.0))),
    );
    const absEle = uniforms.uOriginElevationM.add(positionWorld.y);

    const bId = floor(aBldgId.add(0.5));
    const bCell = vec2(mod(bId, 257.0), floor(bId.div(257.0)).add(1.0));
    const bSeed = bHash21Tsl(bCell.add(vec2(3.17, 11.43)));
    const bSeed2 = bHash21Tsl(bCell.add(vec2(19.3, 7.1)));

    const isRoof = step(0.30, abs(faceN.y));
    const isFlatRoof = smoothstep(0.94, 0.99, abs(faceN.y));

    const outCol = vec3(0.88, 0.86, 0.82).toVar();
    const outWindowMask = float(0.0).toVar();
    const outLitMask = float(0.0).toVar();
    const outLitCol = vec3(1.0, 0.76, 0.42).toVar();
    const outNormPerturb = vec2(0.0, 0.0).toVar();

    const refAxis = select(abs(faceN.y).lessThan(0.95), vec3(0.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0));
    const tangentU = normalize(cross(refAxis, faceN).add(vec3(0.00001, 0.0, 0.0)));

    If(isRoof.greaterThan(0.5), () => {
      // Real photo-scanned Swiss terracotta clay roof tiles + alpine slate variation
      const roofUv = positionWorld.xz.mul(0.32);
      const scannedRoof = roofTexNode.sample(roofUv).rgb;
      const tileUv = positionWorld.xz.mul(2.3);
      const row = floor(tileUv.y);
      const stagger = mod(row, 2.0).mul(0.5);
      const tileF = fract(vec2(tileUv.x.add(stagger), tileUv.y));
      const tileVar = bHash21Tsl(floor(vec2(tileUv.x.add(stagger), row))).sub(0.5).mul(0.10);

      const useSlate = absEle.greaterThan(1280.0).or(bSeed.greaterThan(0.66));
      const terraCol = scannedRoof.mul(vec3(1.12, 0.98, 0.90)).add(vec3(tileVar.mul(0.5), tileVar.mul(0.22), tileVar.mul(0.14)));
      const slateLum = dot(scannedRoof, vec3(0.30, 0.59, 0.11));
      const slateCol = vec3(0.24, 0.26, 0.29).mul(float(0.62).add(slateLum.mul(0.85)));
      const flatCol = vec3(0.45, 0.46, 0.47).mul(float(0.88).add(bNoiseTsl(positionWorld.xz.mul(1.8)).mul(0.20)));
      const pitchedBase = select(useSlate, slateCol, terraCol);
      const roofMoss = smoothstep(0.60, 0.86, bNoiseTsl(positionWorld.xz.mul(0.45).add(bCell))).mul(
        float(1.0).sub(isFlatRoof),
      );
      const pitchedCol = mix(pitchedBase, vec3(0.24, 0.29, 0.18), roofMoss.mul(0.20));
      outCol.assign(mix(pitchedCol, flatCol, isFlatRoof));

      const tileLap = float(1.0).sub(smoothstep(0.0, 0.22, tileF.y)).mul(0.55).sub(0.15);
      const tileCurve = cos(tileF.x.mul(6.28318)).mul(select(useSlate, float(0.10), float(0.32)));
      outNormPerturb.assign(vec2(tileCurve, tileLap).mul(float(1.0).sub(isFlatRoof)));
    }).Else(() => {
      const uLeft = aWallBounds.x;
      const uRight = aWallBounds.y;
      const vAboveGround = aWallBounds.z;
      const distToRoof = aWallBounds.w;
      const panelW = uLeft.add(uRight);

      const fallbackU = select(abs(faceN.x).greaterThan(abs(faceN.z)), positionWorld.z, positionWorld.x);
      const wallU = select(panelW.greaterThan(0.1), uLeft, fallbackU);
      const wallV = vAboveGround;

      const plasterN0 = bNoiseTsl(vec2(wallU, wallV).mul(3.8));
      const plasterNx = bNoiseTsl(vec2(wallU.add(0.06), wallV).mul(3.8));
      const plasterNy = bNoiseTsl(vec2(wallU, wallV.add(0.06)).mul(3.8));
      const plasterGrain = plasterN0.sub(0.5).mul(0.07);

      const isAlpineTimber = absEle.greaterThan(1050.0).and(bSeed.lessThan(0.62)).or(bSeed.lessThan(0.09));
      const isTicinoStone = absEle.greaterThan(1480.0).and(bSeed.greaterThan(0.72)).or(absEle.greaterThan(1850.0).and(bSeed.greaterThan(0.62)));
      const isEngadinPlaster = absEle.greaterThan(1350.0).and(bSeed.greaterThanEqual(0.55)).and(bSeed.lessThanEqual(0.72));
      const isModernSwiss = absEle.lessThan(920.0).and(bSeed.greaterThan(0.34));
      const isStone = isTicinoStone;

      const wallCol = vec3(0.93, 0.92, 0.89).toVar();

      If(isStone, () => {
        const sRow = floor(wallV.mul(2.6));
        const sOffX = wallU.mul(1.4).add(mod(sRow, 2.0).mul(0.5));
        const sCol = floor(sOffX);
        const sfY = fract(wallV.mul(2.6));
        const sfX = fract(sOffX);
        const mortar = smoothstep(0.0, 0.09, sfY).mul(smoothstep(0.0, 0.08, sfX));
        const sv = float(0.42).add(bHash21Tsl(vec2(sCol, sRow)).mul(0.18));
        // Ticino gneiss stonework cool-grey mineral variation
        wallCol.assign(vec3(sv.add(0.015), sv.add(0.012), sv.add(0.008)).mul(float(0.68).add(mortar.mul(0.32))));
        outNormPerturb.assign(
          vec2(
            float(0.5).sub(sfX).mul(float(1.0).sub(smoothstep(0.06, 0.16, min(sfX, float(1.0).sub(sfX))))),
            float(0.5).sub(sfY).mul(float(1.0).sub(smoothstep(0.08, 0.18, min(sfY, float(1.0).sub(sfY))))),
          ).mul(0.65),
        );
      }).ElseIf(isEngadinPlaster, () => {
        // Engadin thick lime-plaster facade with subtle sgraffito band near floor heights
        const stuccoSample = stuccoTexNode.sample(vec2(wallU, wallV).mul(0.24)).rgb;
        const sgraffBand = smoothstep(0.18, 0.24, abs(fract(wallV.div(3.0)).sub(0.04)));
        const engTint = mix(vec3(0.92, 0.89, 0.82), vec3(0.84, 0.80, 0.72), bSeed2.mul(0.6));
        wallCol.assign(engTint.mul(mix(vec3(0.76, 0.74, 0.70), vec3(1.0, 1.0, 1.0), sgraffBand)).mul(float(0.82).add(stuccoSample.r.mul(0.28))));
        outNormPerturb.assign(vec2(plasterN0.sub(plasterNx), plasterN0.sub(plasterNy)).mul(2.1));
      }).ElseIf(isAlpineTimber, () => {
        const plankIdx = floor(wallV.mul(4.4));
        const plankF = fract(wallV.mul(4.4));
        const groove = smoothstep(0.0, 0.14, plankF);
        const pv = bHash21Tsl(vec2(plankIdx, bSeed.mul(17.0))).sub(0.5).mul(0.07);
        const woodCol = vec3(float(0.37).add(pv), float(0.24).add(pv.mul(0.7)), float(0.14).add(pv.mul(0.5))).mul(
          float(0.66).add(groove.mul(0.34)),
        );
        const groundPlaster = float(1.0).sub(smoothstep(2.65, 2.95, vAboveGround));
        const plasterCol = vec3(0.88, 0.85, 0.79).add(plasterGrain);
        wallCol.assign(mix(woodCol, plasterCol, groundPlaster));
        const woodBump = vec2(plasterN0.sub(plasterNx).mul(0.4), float(0.5).sub(plankF).mul(0.55));
        const stuccoBump = vec2(plasterN0.sub(plasterNx), plasterN0.sub(plasterNy)).mul(1.6);
        outNormPerturb.assign(mix(woodBump, stuccoBump, groundPlaster));
      }).Else(() => {
        // Real photo-scanned Swiss stucco plaster micro-texture tinted for modern white/grey vs classic warm stucco
        const stuccoSample = stuccoTexNode.sample(vec2(wallU, wallV).mul(0.28)).rgb;
        const stuccoDetail = mix(vec3(1.0, 1.0, 1.0), stuccoSample.div(vec3(0.78, 0.77, 0.75)), 0.55);
        const tintWhite = vec3(0.95, 0.95, 0.93);
        const tintModernGrey = vec3(0.78, 0.79, 0.80);
        const tintWarm = vec3(0.89, 0.83, 0.72);
        const modernCol = mix(tintWhite, tintModernGrey, step(0.68, bSeed2).mul(0.85));
        const tradCol = mix(tintWhite, tintWarm, bSeed2.mul(0.62));
        wallCol.assign(select(isModernSwiss, modernCol, tradCol).mul(stuccoDetail).add(plasterGrain.mul(0.45)));
        outNormPerturb.assign(vec2(plasterN0.sub(plasterNx), plasterN0.sub(plasterNy)).mul(1.8));
      });

      // Ground-base plinth trim, subtle rain-splash weathering & natural eave overhang contact AO
      const basePlinth = float(1.0).sub(smoothstep(0.45, 0.58, vAboveGround));
      const splashNoise = bNoiseTsl(vec2(wallU.mul(1.8), wallV.mul(3.2)));
      const splashZone = float(1.0).sub(smoothstep(0.0, 0.92, vAboveGround)).mul(float(0.65).add(splashNoise.mul(0.35)));
      wallCol.assign(mix(wallCol, vec3(0.50, 0.49, 0.46).add(plasterGrain.mul(0.5)), basePlinth.mul(0.84)));
      wallCol.mulAssign(float(1.0).sub(splashZone.mul(0.16)));
      const eaveAo = mix(float(0.56), float(1.0), smoothstep(0.0, 0.78, distToRoof));
      const groundAo = mix(float(0.76), float(1.0), smoothstep(0.0, 0.85, vAboveGround));
      wallCol.mulAssign(eaveAo.mul(groundAo));

      // Centered integer Swiss window bays with clean 0.55m corner margins & 0.62m roofline clearance
      const edgeMargin = float(0.55);
      const usableW = max(float(0.0), panelW.sub(edgeMargin.mul(2.0)));
      const numBays = floor(usableW.div(2.55));

      const inBayBounds = numBays
        .greaterThanEqual(1.0)
        .and(uLeft.greaterThanEqual(edgeMargin))
        .and(uRight.greaterThanEqual(edgeMargin))
        .and(vAboveGround.greaterThanEqual(0.55))
        .and(distToRoof.greaterThanEqual(0.62));

      If(inBayBounds, () => {
        const bayW = usableW.div(max(numBays, float(1.0)));
        const bayU = uLeft.sub(edgeMargin).div(bayW);
        const floorH = float(3.0);
        const bayV = vAboveGround.sub(0.15).div(floorH);
        const bayId = vec2(floor(bayU), floor(bayV));
        const bayF = vec2(fract(bayU), fract(bayV));

        const bayTopY = bayId.y.add(0.84).mul(floorH).add(0.15);
        const bayClearRoof = step(0.18, distToRoof.sub(max(float(0.0), bayTopY.sub(vAboveGround))));

        const isDoorBay = bayId.y
          .lessThan(0.5)
          .and(numBays.greaterThanEqual(2.0))
          .and(abs(bayId.x.sub(floor(numBays.mul(0.5)))).lessThan(0.5))
          .and(bSeed2.greaterThan(0.35));

        If(isDoorBay, () => {
          const inDoorX = step(0.32, bayF.x).mul(step(bayF.x, 0.68));
          const inDoorY = step(0.0, bayF.y).mul(step(bayF.y, 0.76));
          const inDoorFrameX = step(0.28, bayF.x).mul(step(bayF.x, 0.72));
          const inDoorFrameY = step(0.0, bayF.y).mul(step(bayF.y, 0.80));
          const doorMask = inDoorX.mul(inDoorY);
          const dFrame = max(float(0.0), inDoorFrameX.mul(inDoorFrameY).sub(doorMask));
          const doorWood = vec3(0.24, 0.15, 0.10).mul(float(0.86).add(sin(bayF.x.mul(38.0)).mul(0.14)));
          wallCol.assign(mix(wallCol, vec3(0.86, 0.85, 0.82), dFrame));
          wallCol.assign(mix(wallCol, doorWood, doorMask));
          outNormPerturb.assign(
            select(doorMask.greaterThan(0.5), vec2(cos(bayF.x.mul(38.0)).mul(0.25), float(0.0)), outNormPerturb),
          );
        }).Else(() => {
          const inWinX = step(0.32, bayF.x).mul(step(bayF.x, 0.68));
          const inWinY = step(0.29, bayF.y).mul(step(bayF.y, 0.75));
          const inFrameX = step(0.28, bayF.x).mul(step(bayF.x, 0.72));
          const inFrameY = step(0.25, bayF.y).mul(step(bayF.y, 0.79));
          const inSill = step(0.25, bayF.x).mul(step(bayF.x, 0.75)).mul(step(0.21, bayF.y)).mul(step(bayF.y, 0.26));
          const inSillShadow = step(0.26, bayF.x).mul(step(bayF.x, 0.74)).mul(step(0.16, bayF.y)).mul(step(bayF.y, 0.21));
          const inShutterL = step(0.15, bayF.x).mul(step(bayF.x, 0.27)).mul(inWinY);
          const inShutterR = step(0.73, bayF.x).mul(step(bayF.x, 0.85)).mul(inWinY);

          const winPresence = step(0.14, bHash21Tsl(bayId.add(bCell.mul(3.1)))).mul(bayClearRoof);
          const rawGlassMask = inWinX.mul(inWinY).mul(winPresence);
          const rawMuntin = clamp(
            step(0.478, bayF.x).mul(step(bayF.x, 0.522)).add(step(0.50, bayF.y).mul(step(bayF.y, 0.54))).mul(rawGlassMask),
            0.0,
            1.0,
          );
          // Modern Swiss double-glazed windows skip traditional cross-muntins & wooden shutters
          const muntin = rawMuntin.mul(select(isModernSwiss, float(0.0), float(1.0)));
          const wMask = rawGlassMask.mul(float(1.0).sub(muntin));
          outWindowMask.assign(wMask);

          const frameMask = max(float(0.0), inFrameX.mul(inFrameY).sub(rawGlassMask)).mul(winPresence);
          const sillMask = inSill.mul(winPresence);
          const sillShadowMask = inSillShadow.mul(winPresence);
          const hasShutters = select(isModernSwiss, float(0.0), select(isStone, float(0.35), float(1.0)));
          const shutterMask = max(inShutterL, inShutterR).mul(winPresence).mul(hasShutters);

          const slats = float(0.86).add(sin(vAboveGround.mul(52.0)).mul(0.14));
          const villageShutter = select(
            bSeed2.greaterThan(0.58),
            vec3(0.45, 0.14, 0.14),
            select(bSeed2.greaterThan(0.28), vec3(0.22, 0.28, 0.34), vec3(0.26, 0.34, 0.24)),
          );
          const shutterCol = select(isAlpineTimber, vec3(0.11, 0.27, 0.16), villageShutter).mul(slats);
          const trimCol = select(isModernSwiss, vec3(0.22, 0.24, 0.27), vec3(0.93, 0.92, 0.89));
          const sillCol = vec3(0.76, 0.75, 0.72);

          // 3D Parallax Interior Mapping (ray-casted rooms behind every window pane!)
          const roomRand = bHash21Tsl(bayId.mul(7.3).add(bCell));
          const roomRand2 = bHash21Tsl(bayId.mul(13.7).add(bCell.mul(1.9)));
          const glassCol = vec3(0.07, 0.11, 0.16).toVar();

          If(wMask.greaterThan(0.5), () => {
            const winUv = vec2(bayF.x.sub(0.32).div(0.36), bayF.y.sub(0.29).div(0.46)).mul(2.0).sub(1.0);
            const vWorld = normalize(positionWorld.sub(cameraPosition).add(vec3(0.0, 0.00001, 0.0)));
            const vRoom = vec3(
              dot(vWorld, tangentU),
              dot(vWorld, vec3(0.0, 1.0, 0.0)),
              max(float(0.08), dot(vWorld, faceN.negate())),
            );
            const rDepth = float(1.65);
            const txDen = vRoom.x.add(select(vRoom.x.greaterThanEqual(0.0), float(0.0001), float(-0.0001)));
            const tyDen = vRoom.y.add(select(vRoom.y.greaterThanEqual(0.0), float(0.0001), float(-0.0001)));
            const tx = step(0.0, vRoom.x).mul(2.0).sub(1.0).sub(winUv.x).div(txDen);
            const ty = step(0.0, vRoom.y).mul(2.0).sub(1.0).sub(winUv.y).div(tyDen);
            const tz = rDepth.div(vRoom.z);
            const tHit = min(min(tx, ty), tz);
            const hitP = vec3(winUv.x, winUv.y, float(0.0)).add(vRoom.mul(tHit));

            const roomWall = mix(vec3(0.26, 0.24, 0.21), vec3(0.38, 0.34, 0.28), roomRand);
            const roomCeil = vec3(0.46, 0.44, 0.40);
            const roomFloor = vec3(0.18, 0.12, 0.08);
            const shelfBand = smoothstep(0.15, 0.22, abs(hitP.y.add(0.15)));
            const backWallCol = roomWall.mul(float(0.76).add(shelfBand.mul(0.24)));
            const sideOrBack = select(hitP.z.lessThan(rDepth.sub(0.06)), roomWall.mul(0.78), backWallCol);
            const interiorRaw = select(
              hitP.y.greaterThan(0.94),
              roomCeil,
              select(hitP.y.lessThan(-0.94), roomFloor, sideOrBack),
            );

            const depthShade = exp(tHit.mul(-0.48));
            const revealShadow = float(1.0)
              .sub(smoothstep(0.62, 1.0, winUv.y))
              .mul(float(1.0).sub(smoothstep(0.72, 1.0, abs(winUv.x))));
            const interiorBase = interiorRaw.mul(depthShade).mul(float(0.48).add(revealShadow.mul(0.52)));

            const curtainWave = float(0.74).add(sin(winUv.y.mul(3.1).add(roomRand2.mul(6.0))).mul(0.14));
            const hasCurtain = step(0.32, roomRand2);
            const curtainMask = hasCurtain
              .mul(smoothstep(curtainWave.sub(0.12), curtainWave.add(0.08), abs(winUv.x)))
              .mul(0.58);
            const interior = mix(interiorBase, vec3(0.68, 0.69, 0.67).mul(float(0.6).add(revealShadow.mul(0.4))), curtainMask);

            const fGlass = clamp(float(1.0).sub(max(dot(vWorld.negate(), faceN), float(0.0))), 0.0, 1.0);
            const fresnelG = fGlass.mul(fGlass).mul(fGlass);
            const liveSkyGlass = mix(
              SHARED_AERIAL_UNIFORMS.uAtmoZenithColor.mul(0.75),
              SHARED_AERIAL_UNIFORMS.uAtmoHorizonColor.mul(0.95),
              clamp(float(0.35).add(fresnelG.mul(0.65)), 0.0, 1.0),
            );
            const reflWeight = clamp(
              float(0.20).add(fresnelG.mul(0.62)).mul(float(0.25).add(SHARED_AERIAL_UNIFORMS.uAtmoDaylight.mul(0.75))),
              0.08,
              0.84,
            );
            glassCol.assign(mix(interior.mul(0.58), liveSkyGlass, reflWeight));

            outLitCol.assign(
              mix(vec3(1.0, 0.74, 0.38), vec3(1.0, 0.88, 0.65), step(0.90, hitP.y)).mul(
                float(0.55).add(depthShade.mul(0.45)),
              ),
            );
            outLitMask.assign(step(0.42, roomRand).mul(float(1.0).sub(curtainMask.mul(0.45))));
            outNormPerturb.assign(vec2(0.0, 0.0));
          }).Else(() => {
            If(frameMask.greaterThan(0.5), () => {
              const fx = bayF.x.sub(0.5).mul(2.0);
              const fy = bayF.y.sub(0.52).mul(2.0);
              outNormPerturb.assign(vec2(sign(fx).mul(-0.35), sign(fy).mul(-0.35)));
            }).ElseIf(shutterMask.greaterThan(0.5), () => {
              outNormPerturb.assign(vec2(float(0.0), cos(vAboveGround.mul(52.0)).mul(0.34)));
            }).ElseIf(sillMask.greaterThan(0.5), () => {
              outNormPerturb.assign(vec2(float(0.0), float(0.55)));
            });
          });

          wallCol.mulAssign(float(1.0).sub(sillShadowMask.mul(0.32)));
          wallCol.assign(mix(wallCol, shutterCol, shutterMask));
          wallCol.assign(mix(wallCol, sillCol, sillMask));
          wallCol.assign(mix(wallCol, trimCol, clamp(frameMask.add(muntin), 0.0, 1.0)));
          wallCol.assign(mix(wallCol, glassCol, wMask));
        });
      });

      outCol.assign(wallCol);
    });

    // Wet darkening in rain
    outCol.mulAssign(mix(float(1.0), float(0.78), uniforms.uWetness.mul(float(1.0).sub(outWindowMask))));

    // Pack RGB + windowMask in vec4; encode lit & normal perturbation cleanly via helper outputs
    return vec4(outCol.x, outCol.y, outCol.z, outWindowMask);
  });

  // Evaluate once cleanly: split lightweight window/lighting masks into cohesive TSL nodes
  const mainResult = evalBuilding().toVar();
  const winMask = mainResult.w;

  mat.colorNode = mainResult.rgb;
  mat.roughnessNode = mix(
    mix(float(0.85), float(0.05), winMask),
    float(0.45),
    uniforms.uWetness.mul(0.65),
  );
  mat.metalnessNode = mix(float(0.04), float(0.38), winMask);

  // Architectural surface normal relief (roof tile ridges, chalet clapboard grooves, stucco grain)
  const dpdxN = dFdx(positionWorld);
  const dpdyN = dFdy(positionWorld);
  const fCrossN = cross(dpdxN, dpdyN);
  const fLenN = length(fCrossN);
  const fNorm = select(
    fLenN.greaterThan(0.000001),
    fCrossN.div(max(fLenN, float(0.000001))),
    normalize(normalWorld.add(vec3(0.0, 0.00001, 0.0))),
  );
  const camDistN = length(positionWorld.sub(cameraPosition));
  const bumpFade = float(1.0).sub(smoothstep(18.0, 78.0, camDistN)).mul(float(1.0).sub(winMask));
  const refAxisN = select(abs(fNorm.y).lessThan(0.95), vec3(0.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0));
  const tanU = normalize(cross(refAxisN, fNorm).add(vec3(0.00001, 0.0, 0.0)));
  const bitanV = normalize(cross(fNorm, tanU).add(vec3(0.0, 0.00001, 0.0)));
  const isRoofN = step(0.30, abs(fNorm.y));
  const roofWaveU = cos(fract(positionWorld.x.mul(2.3)).mul(6.28318)).mul(0.22);
  const roofWaveV = float(0.5).sub(fract(positionWorld.z.mul(2.3))).mul(0.28);
  const wallCoordU = select(abs(fNorm.x).greaterThan(abs(fNorm.z)), positionWorld.z, positionWorld.x);
  const wallN0 = bNoiseTsl(vec2(wallCoordU, positionWorld.y).mul(4.2));
  const wallNx = bNoiseTsl(vec2(wallCoordU.add(0.05), positionWorld.y).mul(4.2));
  const wallNy = bNoiseTsl(vec2(wallCoordU, positionWorld.y.add(0.05)).mul(4.2));
  const wallGrooveY = float(0.5).sub(fract(positionWorld.y.mul(4.4))).mul(0.14);
  const bumpU = select(isRoofN.greaterThan(0.5), roofWaveU, wallN0.sub(wallNx).mul(0.95));
  const bumpV = select(isRoofN.greaterThan(0.5), roofWaveV, wallN0.sub(wallNy).mul(0.95).add(wallGrooveY));
  const perturbedNorm = normalize(
    fNorm.add(tanU.mul(bumpU.mul(bumpFade).mul(0.32))).add(bitanV.mul(bumpV.mul(bumpFade).mul(0.32))),
  );
  mat.normalNode = transformNormalToView(perturbedNorm);

  // Warm multi-temperature dusk/night Swiss chalet window glow aligned identically with daytime bay margins!
  const bIdGlow = floor(aBldgId.add(0.5));
  const gEdgeMargin = float(0.45);
  const gUsableW = max(float(0.0), aWallBounds.y.sub(gEdgeMargin.mul(2.0)));
  const gNumBays = max(float(1.0), floor(gUsableW.div(2.55)));
  const gBayW = gUsableW.div(gNumBays);
  const gBayU = aWallBounds.x.sub(gEdgeMargin).div(gBayW);
  const gBayV = aWallBounds.z.sub(0.15).div(3.0);
  const gInBounds = step(gEdgeMargin, aWallBounds.x)
    .mul(step(gEdgeMargin, aWallBounds.y.sub(aWallBounds.x)))
    .mul(step(0.55, aWallBounds.z))
    .mul(step(0.62, aWallBounds.w));
  const bayCell = vec2(floor(gBayU), floor(gBayV));
  const bPair = vec2(mod(bIdGlow, 257.0), floor(bIdGlow.div(257.0)).add(1.0));
  const glowRand = bHash21Tsl(bayCell.mul(7.3).add(bPair));
  const tempRand = bHash21Tsl(bayCell.mul(13.1).add(bPair.mul(2.3)));
  const litWindow = step(0.38, glowRand).mul(winMask).mul(gInBounds);
  const lampColor = mix(
    vec3(1.0, 0.68, 0.30), // cozy 2600K chalet tungsten
    vec3(1.0, 0.88, 0.64), // warm 3400K Swiss living room LED
    tempRand,
  );
  const roomIntensity = float(0.55).add(glowRand.mul(0.65));
  mat.emissiveNode = lampColor.mul(litWindow).mul(roomIntensity).mul(uniforms.uWindowGlow);

  buildingKtx2Upgraders.set(mat, async () => {
    if (ktx2Started || matDisposed || !isKtx2SupportReady()) return 0;
    ktx2Started = true;
    const jobs: ReadonlyArray<[ReturnType<typeof texture>, string, boolean]> = [
      [roofTexNode, SCANNED_KTX2_URLS.roofDiff, true],
      [stuccoTexNode, SCANNED_KTX2_URLS.stuccoDiff, true],
    ];
    let upgraded = 0;
    for (const [node, url, srgb] of jobs) {
      const ktxTex = await loadOptionalKtx2Texture(url, srgb);
      if (!ktxTex) continue;
      if (matDisposed) {
        ktxTex.dispose();
        return upgraded;
      }
      ktx2Owned.push(ktxTex);
      node.value = ktxTex;
      upgraded++;
    }
    return upgraded;
  });

  mat.userData['disposeTextures'] = () => {
    matDisposed = true;
    for (const kt of ktx2Owned) kt.dispose();
    ktx2Owned.length = 0;
    scannedRoofTex.dispose();
    scannedStuccoTex.dispose();
  };
  return mat;
}

/**
 * Native WebGPU / TSL Coursed Swiss Stone / Rendered Cellar Plinth (`Sockelgeschoss`) material.
 */
export function createSwissFoundationMaterial(
  uniforms: SwissBuildingsTslUniforms,
): MeshStandardNodeMaterial {
  const mat = new MeshStandardNodeMaterial({
    color: 0xffffff,
    roughness: 0.92,
    metalness: 0.02,
    side: THREE.DoubleSide,
  });

  const fn = normalize(normalWorld.add(vec3(0.0, 0.00001, 0.0)));
  const fu = select(abs(fn.x).greaterThan(abs(fn.z)), positionWorld.z, positionWorld.x);
  const fv = positionWorld.y;

  const row = floor(fv.mul(2.4));
  const uStag = fu.mul(1.15).add(mod(row, 2.0).mul(0.5));
  const col = floor(uStag);
  const mfY = fract(fv.mul(2.4));
  const mfX = fract(uStag);
  const mortar = smoothstep(0.0, 0.09, mfY).mul(smoothstep(0.0, 0.06, mfX));
  const tone = float(0.52).add(bHash21Tsl(vec2(col, row)).mul(0.14));
  const stoneBlock = vec3(tone.add(0.03), tone.add(0.02), tone.sub(0.01));
  const mortarCol = vec3(0.42, 0.41, 0.38);

  mat.colorNode = mix(mortarCol, stoneBlock, float(0.72).add(mortar.mul(0.28))).mul(
    mix(float(1.0), float(0.76), uniforms.uWetness),
  );
  return mat;
}
