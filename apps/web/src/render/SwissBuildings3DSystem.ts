import * as THREE from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { TilesRenderer } from '3d-tiles-renderer';
import { GLTFExtensionsPlugin } from '3d-tiles-renderer/plugins';
import { geodeticToEcef, lv95ToWGS84, type FloatingOrigin } from '@swiss-cycling/geo';
import { SWISSTOPO_ENDPOINTS, type LV95Coordinate } from '@swiss-cycling/shared';
import {
  attachBuildingIdAttribute,
  attachWallBoundsAttribute,
  buildFoundationSkirtGeometry,
} from './buildingFoundation.js';
import { injectAerialPerspective } from './aerialPerspective.js';

// swisstopo 3D Tiles (`swissBUILDINGS3D`) store orthometric LN02 heights (m ü. M.) directly on WGS84
const SWISS_GEOID_OFFSET_M = 0.0;

export interface SwissBuildingsUniforms {
  uOriginElevationM: { value: number };
  uWindowGlow: { value: number };
  uWetness: { value: number };
}

export interface SwissBuildingsStatus {
  loadedTiles: number;
  visibleMeshes: number;
  downloading: number;
}

/**
 * Computes the exact orthonormal 4x4 transformation matrix mapping WGS84 ECEF coordinates
 * (used by swisstopo 3D Tiles `swissBUILDINGS3D`) into our right-handed Y-up FloatingOrigin
 * Swiss LV95 local frame (+X = LV95 East, +Y = Up, -Z = LV95 North / +Z = LV95 South).
 *
 * Uses the exact local LV95 grid tangent vectors in ECEF so Swiss Oblique Mercator meridian
 * convergence (0.6° in Aargau up to 1.8° in Graubünden) is matched exactly, preventing
 * 20–100 m horizontal building drift into roads kilometers away from the route origin.
 */
export function computeEcefToLocalMatrix(originLV95: LV95Coordinate): THREE.Matrix4 {
  const stepM = 100.0;
  const ele = originLV95.elevation + SWISS_GEOID_OFFSET_M;

  const wgsO = lv95ToWGS84(originLV95);
  const wgsE = lv95ToWGS84({
    east: originLV95.east + stepM,
    north: originLV95.north,
    elevation: originLV95.elevation,
  });
  const wgsN = lv95ToWGS84({
    east: originLV95.east,
    north: originLV95.north + stepM,
    elevation: originLV95.elevation,
  });

  const ecefO = geodeticToEcef(wgsO.lat, wgsO.lon, ele);
  const ecefE = geodeticToEcef(wgsE.lat, wgsE.lon, ele);
  const ecefN = geodeticToEcef(wgsN.lat, wgsN.lon, ele);

  // Exact LV95 Grid East (+X), Up (+Y = East × North), and Grid South (+Z = East × Up = -North)
  const eastAxis = new THREE.Vector3(
    ecefE.x - ecefO.x,
    ecefE.y - ecefO.y,
    ecefE.z - ecefO.z,
  ).normalize();
  const northRaw = new THREE.Vector3(
    ecefN.x - ecefO.x,
    ecefN.y - ecefO.y,
    ecefN.z - ecefO.z,
  );
  const upAxis = new THREE.Vector3().crossVectors(eastAxis, northRaw).normalize();
  const southAxis = new THREE.Vector3().crossVectors(eastAxis, upAxis).normalize();

  const rot = new THREE.Matrix4().set(
    eastAxis.x, eastAxis.y, eastAxis.z, 0,
    upAxis.x, upAxis.y, upAxis.z, 0,
    southAxis.x, southAxis.y, southAxis.z, 0,
    0, 0, 0, 1,
  );
  const trans = new THREE.Matrix4().makeTranslation(-ecefO.x, -ecefO.y, -ecefO.z);
  return rot.multiply(trans);
}

/**
 * World-space Triplanar Swiss Architectural PBR Material applied to real `swissBUILDINGS3D` meshes.
 * Requires zero UVs: classifies pitched roofs vs. flat roofs vs. walls directly from world normals,
 * chooses Swiss chalet timber / village plaster / alpine stone by elevation & building hash,
 * and renders reflective shuttered windows with warm evening interior glow.
 */
function createSwissBuildings3DMaterial(
  uniforms: SwissBuildingsUniforms,
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.85,
    metalness: 0.04,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms['uOriginElevationM'] = uniforms.uOriginElevationM;
    shader.uniforms['uWindowGlow'] = uniforms.uWindowGlow;
    shader.uniforms['uWetness'] = uniforms.uWetness;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aBldgId;
        attribute vec4 aWallBounds;
        varying vec3 vBldgWorldPos;
        varying vec3 vBldgWorldNormal;
        varying float vBldgId;
        varying vec4 vWallBounds;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec4 bldgWp = modelMatrix * vec4(transformed, 1.0);
        vBldgWorldPos = bldgWp.xyz;
        vBldgWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
        vBldgId = aBldgId;
        vWallBounds = aWallBounds;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uOriginElevationM;
        uniform float uWindowGlow;
        uniform float uWetness;
        varying vec3 vBldgWorldPos;
        varying vec3 vBldgWorldNormal;
        varying float vBldgId;
        varying vec4 vWallBounds;

        float bHash21(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.23);
          return fract(p.x * p.y);
        }
        float bNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(bHash21(i), bHash21(i + vec2(1.0, 0.0)), u.x),
            mix(bHash21(i + vec2(0.0, 1.0)), bHash21(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        // Use razor-sharp per-face normal so sloped roofs never bleed tiles onto vertical gable walls
        vec3 dpdx = dFdx(vBldgWorldPos);
        vec3 dpdy = dFdy(vBldgWorldPos);
        vec3 faceCross = cross(dpdx, dpdy);
        float faceCrossLen = length(faceCross);
        vec3 faceN = faceCrossLen > 1e-6 ? (faceCross / faceCrossLen) : normalize(vBldgWorldNormal + vec3(0.0, 1e-5, 0.0));
        float absEle = uOriginElevationM + vBldgWorldPos.y;

        // Exact per-building cohesive style seed (zero split roofs or split facades!)
        float bId = floor(vBldgId + 0.5);
        vec2 bCell = vec2(mod(bId, 257.0), floor(bId / 257.0) + 1.0);
        float bSeed = bHash21(bCell + vec2(3.17, 11.43));
        float bSeed2 = bHash21(bCell + vec2(19.3, 7.1));

        float isRoof = step(0.30, abs(faceN.y));
        float isFlatRoof = smoothstep(0.94, 0.99, abs(faceN.y));
        float windowMask = 0.0;
        float litMask = 0.0;
        vec3 litRoomCol = vec3(1.0, 0.76, 0.42);
        vec2 bldgNormPerturb = vec2(0.0);
        vec3 bldgTangentU = normalize(cross(abs(faceN.y) < 0.95 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0), faceN) + vec3(1e-5, 0.0, 0.0));
        vec3 bldgTangentV = normalize(cross(faceN, bldgTangentU) + vec3(0.0, 1e-5, 0.0));
        float bldgCamDist = length(vBldgWorldPos - cameraPosition);

        if (isRoof > 0.5) {
          // Swiss Roof Tiles with 3D scalloped pantile normal relief & subtle alpine moss weathering
          vec2 roofUv = vBldgWorldPos.xz * 2.3;
          float row = floor(roofUv.y);
          float stagger = mod(row, 2.0) * 0.5;
          vec2 tileF = fract(vec2(roofUv.x + stagger, roofUv.y));
          float seam = smoothstep(0.0, 0.09, tileF.x) * smoothstep(0.0, 0.14, tileF.y);
          float tileVar = (bHash21(floor(vec2(roofUv.x + stagger, row))) - 0.5) * 0.14;

          bool useSlate = absEle > 1280.0 || bSeed > 0.72;
          vec3 terraCol = vec3(0.54, 0.25, 0.16) + vec3(tileVar * 0.75, tileVar * 0.32, tileVar * 0.22);
          vec3 slateCol = vec3(0.24, 0.26, 0.29) + vec3(tileVar * 0.45);
          vec3 flatCol = vec3(0.42, 0.43, 0.44) * (0.90 + 0.18 * bNoise(vBldgWorldPos.xz * 1.8));
          vec3 pitchedCol = (useSlate ? slateCol : terraCol) * (0.76 + 0.24 * seam);
          // Subtle moss/lichen weathering streaks on older roofs
          float roofMoss = smoothstep(0.58, 0.84, bNoise(vBldgWorldPos.xz * 0.45 + bCell)) * (1.0 - isFlatRoof);
          pitchedCol = mix(pitchedCol, vec3(0.24, 0.29, 0.18), roofMoss * 0.22);
          diffuseColor.rgb = mix(pitchedCol, flatCol, isFlatRoof);

          // Scalloped roof tile normal perturbation (catches grazing sunlight across every course!)
          float tileLap = (1.0 - smoothstep(0.0, 0.22, tileF.y)) * 0.55 - 0.15;
          float tileCurve = cos(tileF.x * 6.28318) * (useSlate ? 0.10 : 0.34);
          bldgNormPerturb = vec2(tileCurve, tileLap) * (1.0 - isFlatRoof);
        } else {
          float uLeft = vWallBounds.x;
          float uRight = vWallBounds.y;
          float vAboveGround = vWallBounds.z;
          float distToRoof = vWallBounds.w;
          float panelW = uLeft + uRight;

          // Fallback world U for meshes without wall bounds
          float wallU = panelW > 0.1 ? uLeft : (abs(faceN.x) > abs(faceN.z) ? vBldgWorldPos.z : vBldgWorldPos.x);
          float wallV = vAboveGround;
          float plasterN0 = bNoise(vec2(wallU, wallV) * 3.8);
          float plasterNx = bNoise(vec2(wallU + 0.06, wallV) * 3.8);
          float plasterNy = bNoise(vec2(wallU, wallV + 0.06) * 3.8);
          float plasterGrain = (plasterN0 - 0.5) * 0.07;

          // Classify Swiss Facade Material: Alpine Timber Chalet vs. Village Stucco vs. Stone
          bool isAlpineTimber = (absEle > 1050.0 && bSeed < 0.62) || bSeed < 0.22;
          bool isStone = absEle > 1850.0 && bSeed > 0.62;

          vec3 wallCol;
          if (isStone) {
            float sRow = floor(wallV * 2.6);
            float sCol = floor(wallU * 1.4 + mod(sRow, 2.0) * 0.5);
            float sfY = fract(wallV * 2.6);
            float sfX = fract(wallU * 1.4 + mod(sRow, 2.0) * 0.5);
            float mortar = smoothstep(0.0, 0.09, sfY) * smoothstep(0.0, 0.08, sfX);
            float sv = 0.44 + bHash21(vec2(sCol, sRow)) * 0.16;
            wallCol = vec3(sv + 0.02, sv + 0.01, sv) * (0.68 + 0.32 * mortar);
            bldgNormPerturb = vec2((0.5 - sfX) * (1.0 - smoothstep(0.06, 0.16, min(sfX, 1.0 - sfX))), (0.5 - sfY) * (1.0 - smoothstep(0.08, 0.18, min(sfY, 1.0 - sfY)))) * 0.65;
          } else if (isAlpineTimber) {
            // Horizontal weathered Swiss larch planks on upper floors + clean plastered ground floor
            float plankIdx = floor(wallV * 4.4);
            float plankF = fract(wallV * 4.4);
            float groove = smoothstep(0.0, 0.14, plankF);
            float pv = (bHash21(vec2(plankIdx, bSeed * 17.0)) - 0.5) * 0.07;
            vec3 woodCol = vec3(0.37 + pv, 0.24 + pv * 0.7, 0.14 + pv * 0.5) * (0.66 + 0.34 * groove);
            float groundPlaster = 1.0 - smoothstep(2.65, 2.95, vAboveGround);
            vec3 plasterCol = vec3(0.88, 0.85, 0.79) + plasterGrain;
            wallCol = mix(woodCol, plasterCol, groundPlaster);
            vec2 woodBump = vec2((plasterN0 - plasterNx) * 0.4, (0.5 - plankF) * 0.55);
            vec2 stuccoBump = vec2(plasterN0 - plasterNx, plasterN0 - plasterNy) * 1.6;
            bldgNormPerturb = mix(woodBump, stuccoBump, groundPlaster);
          } else {
            // Classic Swiss village stucco (warm white, cream, soft ochre, pale sandstone)
            vec3 tintA = vec3(0.91, 0.88, 0.82);
            vec3 tintB = vec3(0.87, 0.80, 0.68);
            vec3 tintC = vec3(0.85, 0.76, 0.70);
            wallCol = mix(tintA, bSeed2 > 0.5 ? tintB : tintC, bSeed2 * 0.62) + plasterGrain;
            bldgNormPerturb = vec2(plasterN0 - plasterNx, plasterN0 - plasterNy) * 1.8;
          }

          // Subtle ground-base plinth trim & natural eave overhang ambient occlusion shadow
          float basePlinth = 1.0 - smoothstep(0.42, 0.52, vAboveGround);
          wallCol = mix(wallCol, vec3(0.56, 0.55, 0.52) + plasterGrain * 0.5, basePlinth * 0.78);
          float eaveAo = mix(0.66, 1.0, smoothstep(0.0, 0.68, distToRoof));
          float groundAo = mix(0.84, 1.0, smoothstep(0.0, 0.72, vAboveGround));
          wallCol *= eaveAo * groundAo;

          // Centered integer Swiss window bays with clean 0.55m corner margins & 0.62m gable/roof clearance
          float edgeMargin = 0.55;
          float usableW = max(0.0, panelW - edgeMargin * 2.0);
          float numBays = floor(usableW / 2.55);
          if (numBays >= 1.0 && uLeft >= edgeMargin && uRight >= edgeMargin && vAboveGround >= 0.55 && distToRoof >= 0.62) {
            float bayW = usableW / numBays;
            float bayU = (uLeft - edgeMargin) / bayW;
            float floorH = 3.0;
            float bayV = (vAboveGround - 0.15) / floorH;
            vec2 bayId = vec2(floor(bayU), floor(bayV));
            vec2 bayF = vec2(fract(bayU), fract(bayV));

            // Keep full window + shutters strictly below roofline & above ground plinth
            float bayTopY = (bayId.y + 0.84) * floorH + 0.15;
            float bayClearRoof = step(0.18, distToRoof - max(0.0, bayTopY - vAboveGround));

            // Optional ground-floor timber entrance door on center bay of wider walls
            bool isDoorBay = (bayId.y < 0.5 && numBays >= 2.0 && abs(bayId.x - floor(numBays * 0.5)) < 0.5 && bSeed2 > 0.35);
            if (isDoorBay) {
              float inDoorX = step(0.32, bayF.x) * step(bayF.x, 0.68);
              float inDoorY = step(0.0, bayF.y) * step(bayF.y, 0.76);
              float inDoorFrameX = step(0.28, bayF.x) * step(bayF.x, 0.72);
              float inDoorFrameY = step(0.0, bayF.y) * step(bayF.y, 0.80);
              float doorMask = inDoorX * inDoorY;
              float dFrame = max(0.0, inDoorFrameX * inDoorFrameY - doorMask);
              vec3 doorWood = vec3(0.24, 0.15, 0.10) * (0.86 + 0.14 * sin(bayF.x * 38.0));
              wallCol = mix(wallCol, vec3(0.86, 0.85, 0.82), dFrame);
              wallCol = mix(wallCol, doorWood, doorMask);
              if (doorMask > 0.5) bldgNormPerturb = vec2(cos(bayF.x * 38.0) * 0.25, 0.0);
            } else {
              float inWinX = step(0.32, bayF.x) * step(bayF.x, 0.68);
              float inWinY = step(0.29, bayF.y) * step(bayF.y, 0.75);
              float inFrameX = step(0.28, bayF.x) * step(bayF.x, 0.72);
              float inFrameY = step(0.25, bayF.y) * step(bayF.y, 0.79);
              float inSill = step(0.25, bayF.x) * step(bayF.x, 0.75) * step(0.21, bayF.y) * step(bayF.y, 0.26);
              float inSillShadow = step(0.26, bayF.x) * step(bayF.x, 0.74) * step(0.16, bayF.y) * step(bayF.y, 0.21);
              float inShutterL = step(0.15, bayF.x) * step(bayF.x, 0.27) * inWinY;
              float inShutterR = step(0.73, bayF.x) * step(bayF.x, 0.85) * inWinY;

              float winPresence = step(0.14, bHash21(bayId + bCell * 3.1)) * bayClearRoof;
              float rawGlassMask = inWinX * inWinY * winPresence;
              windowMask = rawGlassMask;
              float frameMask = max(0.0, inFrameX * inFrameY - rawGlassMask) * winPresence;
              float sillMask = inSill * winPresence;
              float sillShadowMask = inSillShadow * winPresence;
              float shutterMask = max(inShutterL, inShutterR) * winPresence * (isStone ? 0.35 : 1.0);

              // Classic white Swiss muntin crossbars inside window glass
              float muntin = (step(0.478, bayF.x) * step(bayF.x, 0.522) + step(0.50, bayF.y) * step(bayF.y, 0.54)) * windowMask;
              muntin = clamp(muntin, 0.0, 1.0);
              windowMask *= (1.0 - muntin);

              // Subtle louver slats on Swiss wooden shutters + real slat normal relief
              float slats = 0.86 + 0.14 * sin(vAboveGround * 52.0);
              vec3 shutterCol = (isAlpineTimber
                ? vec3(0.11, 0.27, 0.16)
                : (bSeed2 > 0.58 ? vec3(0.45, 0.14, 0.14) : (bSeed2 > 0.28 ? vec3(0.22, 0.28, 0.34) : vec3(0.26, 0.34, 0.24)))) * slats;
              vec3 trimCol = vec3(0.93, 0.92, 0.89);
              vec3 sillCol = vec3(0.76, 0.75, 0.72);

              // Phase P3: 3D Parallax Interior Mapping (ray-casted rooms behind every window pane!)
              float roomRand = bHash21(bayId * 7.3 + bCell);
              float roomRand2 = bHash21(bayId * 13.7 + bCell * 1.9);
              vec3 glassCol = vec3(0.07, 0.11, 0.16);
              if (windowMask > 0.5) {
                vec2 winUv = vec2((bayF.x - 0.32) / 0.36, (bayF.y - 0.29) / 0.46) * 2.0 - 1.0;
                vec3 vWorld = normalize(vBldgWorldPos - cameraPosition + vec3(0.0, 1e-5, 0.0));
                vec3 vRoom = vec3(dot(vWorld, bldgTangentU), dot(vWorld, vec3(0.0, 1.0, 0.0)), max(0.08, dot(vWorld, -faceN)));
                float rDepth = 1.65;
                float tx = (step(0.0, vRoom.x) * 2.0 - 1.0 - winUv.x) / (vRoom.x + (vRoom.x >= 0.0 ? 1e-4 : -1e-4));
                float ty = (step(0.0, vRoom.y) * 2.0 - 1.0 - winUv.y) / (vRoom.y + (vRoom.y >= 0.0 ? 1e-4 : -1e-4));
                float tz = rDepth / vRoom.z;
                float tHit = min(min(tx, ty), tz);
                vec3 hitP = vec3(winUv, 0.0) + vRoom * tHit;

                // Classify 3D room ceiling, oak floor, side walls, and warm Swiss plaster back wall
                vec3 roomWall = mix(vec3(0.26, 0.24, 0.21), vec3(0.38, 0.34, 0.28), roomRand);
                vec3 roomCeil = vec3(0.46, 0.44, 0.40);
                vec3 roomFloor = vec3(0.18, 0.12, 0.08);
                vec3 interior = roomWall;
                if (hitP.y > 0.94) interior = roomCeil;
                else if (hitP.y < -0.94) interior = roomFloor;
                else if (hitP.z < rDepth - 0.06) interior = roomWall * 0.78;
                else {
                  // Subtle interior back-wall depth & soft frame/shelf band
                  float shelfBand = smoothstep(0.15, 0.22, abs(hitP.y + 0.15));
                  interior *= (0.76 + 0.24 * shelfBand);
                }

                // Depth falloff inside room + sunken 18cm window reveal shadow at top & sides
                float depthShade = exp(-tHit * 0.48);
                float revealShadow = smoothstep(1.0, 0.62, winUv.y) * smoothstep(1.0, 0.72, abs(winUv.x));
                interior *= depthShade * (0.48 + 0.52 * revealShadow);

                // Optional sheer white Swiss curtain draping upper/side edge
                float curtainWave = 0.74 + 0.14 * sin(winUv.y * 3.1 + roomRand2 * 6.0);
                float hasCurtain = step(0.32, roomRand2);
                float curtainMask = hasCurtain * smoothstep(curtainWave - 0.12, curtainWave + 0.08, abs(winUv.x)) * 0.58;
                interior = mix(interior, vec3(0.68, 0.69, 0.67) * (0.6 + 0.4 * revealShadow), curtainMask);

                // Physical grazing glass Fresnel sky tint over the 3D interior
                float fGlass = clamp(1.0 - max(dot(-vWorld, faceN), 0.0), 0.0, 1.0);
                float fresnelG = fGlass * fGlass * fGlass;
                glassCol = mix(interior * 0.62, vec3(0.18, 0.28, 0.38), 0.22 + fresnelG * 0.52);

                litRoomCol = mix(vec3(1.0, 0.74, 0.38), vec3(1.0, 0.88, 0.65), step(0.90, hitP.y)) * (0.55 + 0.45 * depthShade);
                litMask = step(0.42, roomRand) * (1.0 - curtainMask * 0.45);
                // Crisp flat mirror glass normal (no plaster bump inside glass!)
                bldgNormPerturb = vec2(0.0);
              } else {
                // Normal-map relief for recessed window frame, protruding shutters, and stone sill
                if (frameMask > 0.5) {
                  float fx = (bayF.x - 0.5) * 2.0;
                  float fy = (bayF.y - 0.52) * 2.0;
                  bldgNormPerturb = vec2(-sign(fx) * 0.35, -sign(fy) * 0.35);
                } else if (shutterMask > 0.5) {
                  bldgNormPerturb = vec2(0.0, cos(vAboveGround * 52.0) * 0.34);
                } else if (sillMask > 0.5) {
                  bldgNormPerturb = vec2(0.0, 0.55);
                }
              }

              wallCol *= (1.0 - sillShadowMask * 0.32);
              wallCol = mix(wallCol, shutterCol, shutterMask);
              wallCol = mix(wallCol, sillCol, sillMask);
              wallCol = mix(wallCol, trimCol, clamp(frameMask + muntin, 0.0, 1.0));
              wallCol = mix(wallCol, glassCol, windowMask);
            }
          }

          diffuseColor.rgb = wallCol;
        }

        // Wet surface darkening in rain
        diffuseColor.rgb *= mix(1.0, 0.78, uWetness * (1.0 - windowMask));`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          // Apply architectural PBR normal relief (recessed windows, shutters, sills, stucco, timber & scalloped roof tiles)
          float bNFade = 1.0 - smoothstep(45.0, 220.0, bldgCamDist);
          if (bNFade > 0.01 && dot(bldgNormPerturb, bldgNormPerturb) > 1e-5) {
            vec3 worldN = normalize(faceN + (bldgTangentU * bldgNormPerturb.x + bldgTangentV * bldgNormPerturb.y) * (0.42 * bNFade));
            vec3 viewN = normalize((viewMatrix * vec4(worldN, 0.0)).xyz + vec3(0.0, 0.0, 1e-5));
            normal = normalize(mix(normal, viewN, bNFade * 0.85));
          }
        }`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        // Window glass is crisp & reflective (picks up PMREM alpine sky IBL!)
        roughnessFactor = mix(roughnessFactor, 0.05, windowMask);
        roughnessFactor = mix(roughnessFactor, 0.45, uWetness * 0.65);`,
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
        metalnessFactor = mix(metalnessFactor, 0.38, windowMask);`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        totalEmissiveRadiance += litRoomCol * litMask * uWindowGlow;`,
      );
    injectAerialPerspective(shader);
  };
  mat.customProgramCacheKey = () => 'swiss-buildings-3d-triplanar-v4-p3';
  return mat;
}

/**
 * Textured Swiss Stone / Rendered Cellar Plinth (`Sockelgeschoss`) material so
 * hillside foundations blend naturally into both the plaster walls above and
 * the terrain slopes below (eliminating blunt untextured dark-grey boxes).
 */
function createSwissFoundationMaterial(
  uniforms: SwissBuildingsUniforms,
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.92,
    metalness: 0.02,
    side: THREE.DoubleSide,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms['uWetness'] = uniforms.uWetness;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vFndWorldPos;
        varying vec3 vFndWorldNormal;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vFndWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vFndWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uWetness;
        varying vec3 vFndWorldPos;
        varying vec3 vFndWorldNormal;

        float fHash21(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.23);
          return fract(p.x * p.y);
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 fn = normalize(vFndWorldNormal + vec3(0.0, 1e-5, 0.0));
        float fu = abs(fn.x) > abs(fn.z) ? vFndWorldPos.z : vFndWorldPos.x;
        float fv = vFndWorldPos.y;
        // Coursed alpine limestone/concrete cellar blocks with soft mortar seams
        float row = floor(fv * 2.4);
        float col = floor(fu * 1.15 + mod(row, 2.0) * 0.5);
        float mfY = fract(fv * 2.4);
        float mfX = fract(fu * 1.15 + mod(row, 2.0) * 0.5);
        float mortar = smoothstep(0.0, 0.09, mfY) * smoothstep(0.0, 0.06, mfX);
        float tone = 0.52 + fHash21(vec2(col, row)) * 0.14;
        vec3 stoneBlock = vec3(tone + 0.03, tone + 0.02, tone - 0.01);
        vec3 mortarCol = vec3(0.42, 0.41, 0.38);
        diffuseColor.rgb = mix(mortarCol, stoneBlock, 0.72 + 0.28 * mortar);
        diffuseColor.rgb *= mix(1.0, 0.76, uWetness);`,
      );
    injectAerialPerspective(shader);
  };
  mat.customProgramCacheKey = () => 'swiss-foundation-stone-v1-p1';
  return mat;
}

/**
 * Streams official swisstopo `ch.swisstopo.swissbuildings3d.3d` OGC 3D Tiles 1.1
 * (exact real-world footprints, roofs, dormers, churches & chalets across all of Switzerland)
 * with zero rate limits, aligned via exact ECEF -> FloatingOrigin ENU transformation.
 */
export class SwissBuildings3DSystem {
  public readonly group = new THREE.Group();
  private tilesRenderer: TilesRenderer | null = null;
  private dracoLoader: DRACOLoader | null = null;
  /**
   * Dedicated culling camera synced to the main camera each frame, with a 2.6 km far plane
   * so `TilesRenderer` streams ONLY buildings within 2.6 km of the rider instead of filling
   * its LRU cache with distant tiles across the 75 km mountain horizon.
   */
  private readonly buildingsCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2600);
  private sharedMaterial: THREE.MeshStandardMaterial | null = null;
  private foundationMaterial: THREE.MeshStandardMaterial | null = null;
  private readonly uniforms: SwissBuildingsUniforms = {
    uOriginElevationM: { value: 1500 },
    uWindowGlow: { value: 0.15 },
    uWetness: { value: 0 },
  };
  private loadedTilesCount = 0;
  private visibleMeshesCount = 0;
  private disposed = false;

  constructor() {
    this.group.name = 'SwissBuildings3DGroup';
  }

  public getStatus(): SwissBuildingsStatus {
    const downloading =
      (this.tilesRenderer as unknown as { stats?: { downloading?: number } } | null)?.stats
        ?.downloading ?? 0;
    return {
      loadedTiles: this.loadedTilesCount,
      visibleMeshes: this.visibleMeshesCount,
      downloading,
    };
  }

  public initForOrigin(
    origin: FloatingOrigin,
    camera: THREE.PerspectiveCamera,
    renderer: THREE.WebGLRenderer,
  ): void {
    this.clear();
    if (this.disposed) return;

    this.sharedMaterial = createSwissBuildings3DMaterial(this.uniforms);
    this.foundationMaterial = createSwissFoundationMaterial(this.uniforms);
    const dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath('/draco/');
    this.dracoLoader = dracoLoader;

    const tiles = new TilesRenderer(SWISSTOPO_ENDPOINTS.buildings3dTiles);
    // swisstopo swissBUILDINGS3D .b3dm payloads use Draco compression + Cesium RTC centers
    tiles.registerPlugin(
      new GLTFExtensionsPlugin({
        dracoLoader,
        rtc: true,
        metadata: true,
        autoDispose: false,
      }),
    );

    // Tune screen-space error & LRU memory budget for crisp village buildings at 60 FPS
    // Note: swisstopo sb3_0 (swissBUILDINGS3D 3.0) nests sub-tilesets 16–20 levels deep before
    // leaf .b3dm files, so maxDepth MUST remain Infinity (default) rather than capping at 16.
    tiles.errorTarget = 8;
    tiles.maxDepth = Infinity;
    tiles.lruCache.minSize = 300;
    tiles.lruCache.maxSize = 800;
    tiles.downloadQueue.maxJobs = 12;
    tiles.loadSiblings = false;

    this.syncCullingCamera(camera);
    tiles.setCamera(this.buildingsCamera);
    tiles.setResolutionFromRenderer(this.buildingsCamera, renderer);

    tiles.addEventListener('load-model', (event: { scene: THREE.Object3D }) => {
      this.loadedTilesCount++;
      event.scene.updateMatrixWorld(true);
      const groupWorld = tiles.group.matrixWorld;
      const fullMat = new THREE.Matrix4();
      const upLocal = new THREE.Vector3();
      const foundationMeshes: Array<{ parent: THREE.Object3D; mesh: THREE.Mesh }> = [];

      event.scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          attachBuildingIdAttribute(obj.geometry, this.loadedTilesCount);

          // Compute exact local up vector for wall-panel bounds & downhill foundation plinths
          fullMat.multiplyMatrices(groupWorld, obj.matrixWorld);
          const e = fullMat.elements;
          upLocal.set(e[1]!, e[5]!, e[9]!).normalize();

          const origGeom = obj.geometry;
          const boundedGeom = attachWallBoundsAttribute(origGeom, upLocal);
          if (boundedGeom !== origGeom) {
            origGeom.dispose();
            obj.geometry = boundedGeom;
          }

          obj.material = this.sharedMaterial!;
          obj.castShadow = true;
          obj.receiveShadow = true;
          this.visibleMeshesCount++;

          // Anchor downhill hillside corners with a deep 14m textured Swiss cellar foundation plinth (Sockelgeschoss)
          const skirtGeom = buildFoundationSkirtGeometry(obj.geometry, upLocal, 14.0);
          if (skirtGeom && this.foundationMaterial) {
            const skirtMesh = new THREE.Mesh(skirtGeom, this.foundationMaterial);
            skirtMesh.name = 'swiss_foundation_plinth';
            skirtMesh.castShadow = true;
            skirtMesh.receiveShadow = true;
            skirtMesh.frustumCulled = false;
            foundationMeshes.push({ parent: obj, mesh: skirtMesh });
          }
        }
      });

      for (const item of foundationMeshes) {
        item.parent.add(item.mesh);
      }
    });

    tiles.addEventListener('dispose-model', (event: { scene: THREE.Object3D }) => {
      this.loadedTilesCount = Math.max(0, this.loadedTilesCount - 1);
      event.scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          if (obj.name === 'swiss_foundation_plinth') {
            obj.geometry.dispose();
          } else {
            this.visibleMeshesCount = Math.max(0, this.visibleMeshesCount - 1);
          }
        }
      });
    });

    this.tilesRenderer = tiles;
    this.group.add(tiles.group);
    this.syncOrigin(origin);
  }

  /** Re-align ECEF -> Local ENU transform whenever route starts or FloatingOrigin re-centers */
  public syncOrigin(origin: FloatingOrigin): void {
    if (!this.tilesRenderer) return;
    const orig = origin.getOrigin();
    this.uniforms.uOriginElevationM.value = orig.elevation;

    const ecefToLocal = computeEcefToLocalMatrix(orig);
    this.tilesRenderer.group.matrixAutoUpdate = false;
    this.tilesRenderer.group.matrix.copy(ecefToLocal);
    this.tilesRenderer.group.matrixWorldNeedsUpdate = true;
    this.group.updateMatrixWorld(true);
  }

  private syncCullingCamera(camera: THREE.PerspectiveCamera): void {
    camera.updateMatrixWorld();
    this.buildingsCamera.fov = camera.fov;
    this.buildingsCamera.aspect = camera.aspect;
    this.buildingsCamera.near = Math.max(0.5, camera.near);
    this.buildingsCamera.far = 2600;
    this.buildingsCamera.updateProjectionMatrix();
    this.buildingsCamera.position.copy(camera.position);
    this.buildingsCamera.quaternion.copy(camera.quaternion);
    this.buildingsCamera.scale.copy(camera.scale);
    this.buildingsCamera.updateMatrixWorld(true);
    this.buildingsCamera.matrixWorldInverse.copy(this.buildingsCamera.matrixWorld).invert();
  }

  public resize(camera: THREE.PerspectiveCamera, renderer: THREE.WebGLRenderer): void {
    if (this.tilesRenderer) {
      this.syncCullingCamera(camera);
      this.tilesRenderer.setResolutionFromRenderer(this.buildingsCamera, renderer);
    }
  }

  public update(
    camera: THREE.PerspectiveCamera,
    timeOfDayHours: number,
    fogDensity: number,
    wetness: number,
  ): void {
    if (!this.tilesRenderer) return;

    const isEvening = timeOfDayHours > 18.0 || timeOfDayHours < 7.0;
    const duskStrength = isEvening
      ? timeOfDayHours > 18.0
        ? Math.min(1, (timeOfDayHours - 18.0) / 1.4)
        : Math.min(1, (7.0 - timeOfDayHours) / 1.4)
      : 0;
    this.uniforms.uWindowGlow.value = Math.max(duskStrength * 2.1, fogDensity * 0.65);
    this.uniforms.uWetness.value = Math.max(0, Math.min(1, wetness));

    this.syncCullingCamera(camera);
    this.tilesRenderer.update();
  }

  public clear(): void {
    if (this.tilesRenderer) {
      this.group.remove(this.tilesRenderer.group);
      this.tilesRenderer.dispose();
      this.tilesRenderer = null;
    }
    if (this.dracoLoader) {
      this.dracoLoader.dispose();
      this.dracoLoader = null;
    }
    if (this.sharedMaterial) {
      this.sharedMaterial.dispose();
      this.sharedMaterial = null;
    }
    if (this.foundationMaterial) {
      this.foundationMaterial.dispose();
      this.foundationMaterial = null;
    }
    this.loadedTilesCount = 0;
    this.visibleMeshesCount = 0;
  }

  public dispose(): void {
    this.disposed = true;
    this.clear();
  }
}
