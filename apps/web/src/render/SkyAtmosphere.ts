import * as THREE from 'three';
import type { StructureType, WeatherState } from '@swiss-cycling/shared';

const SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uTopColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uGroundColor;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform float uCloudCover;
  varying vec3 vWorldDir;

  void main() {
    vec3 dir = normalize(vWorldDir);
    float h = dir.y;
    vec3 col;
    if (h >= 0.0) {
      float t = pow(1.0 - clamp(h, 0.0, 1.0), 2.4);
      col = mix(uTopColor, uHorizonColor, t);
    } else {
      float t = pow(clamp(-h * 3.0, 0.0, 1.0), 0.7);
      col = mix(uHorizonColor, uGroundColor, t);
    }

    // Mie sun halo & solar disk (attenuated by cloud cover)
    float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
    float sunGlow = pow(sunDot, 10.0) * 0.35 * (1.0 - uCloudCover * 0.75);
    float sunDisk = smoothstep(0.9992, 0.9997, sunDot) * 2.0 * (1.0 - uCloudCover * 0.9);
    col += uSunColor * (sunGlow + sunDisk);

    gl_FragColor = vec4(col, 1.0);
  }
`;

const PRECIP_COUNT = 1800;

/**
 * Physically inspired alpine sky dome, dynamic sun/hemisphere lighting,
 * altitude-aware valley fog (Hochnebel), and rain/snow particle system.
 */
export class SkyAtmosphere {
  public readonly sunLight: THREE.DirectionalLight;
  public readonly hemiLight: THREE.HemisphereLight;
  public readonly headlight: THREE.SpotLight;
  public readonly skyMesh: THREE.Mesh;
  public readonly precipPoints: THREE.Points;

  private readonly skyMaterial: THREE.ShaderMaterial;
  private readonly precipPositions: Float32Array;
  private readonly precipMaterial: THREE.PointsMaterial;
  private readonly fog: THREE.FogExp2;
  private readonly sunDir = new THREE.Vector3(0.5, 0.7, -0.4).normalize();

  constructor(scene: THREE.Scene) {
    // 1. Sky Dome
    const skyGeom = new THREE.SphereGeometry(28_000, 32, 20);
    this.skyMaterial = new THREE.ShaderMaterial({
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTopColor: { value: new THREE.Color(0x1f5ca8) },
        uHorizonColor: { value: new THREE.Color(0xaed0ee) },
        uGroundColor: { value: new THREE.Color(0x4b5862) },
        uSunDir: { value: this.sunDir.clone() },
        uSunColor: { value: new THREE.Color(0xfff4d6) },
        uCloudCover: { value: 0.2 },
      },
    });
    this.skyMesh = new THREE.Mesh(skyGeom, this.skyMaterial);
    this.skyMesh.frustumCulled = false;
    scene.add(this.skyMesh);

    // 2. Sun & Alpine Hemisphere Lighting
    this.sunLight = new THREE.DirectionalLight(0xfff6e5, 2.6);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 1;
    this.sunLight.shadow.camera.far = 350;
    const d = 120;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    this.hemiLight = new THREE.HemisphereLight(0x9bc5f0, 0x4b5645, 0.9);
    scene.add(this.hemiLight);

    // 3. Bike Headlight (activates at dusk, night, or inside Swiss tunnels)
    this.headlight = new THREE.SpotLight(0xfff9e6, 0, 90, Math.PI / 5, 0.55, 1.2);
    scene.add(this.headlight);
    scene.add(this.headlight.target);

    // 4. Exponential Alpine Fog
    this.fog = new THREE.FogExp2(0xaed0ee, 0.00018);
    scene.fog = this.fog;

    // 5. GPU Rain / Snow Particle System around cyclist
    this.precipPositions = new Float32Array(PRECIP_COUNT * 3);
    for (let i = 0; i < PRECIP_COUNT; i++) {
      this.precipPositions[i * 3] = (Math.random() - 0.5) * 60;
      this.precipPositions[i * 3 + 1] = Math.random() * 28;
      this.precipPositions[i * 3 + 2] = (Math.random() - 0.5) * 60;
    }
    const precipGeom = new THREE.BufferGeometry();
    precipGeom.setAttribute('position', new THREE.BufferAttribute(this.precipPositions, 3));
    this.precipMaterial = new THREE.PointsMaterial({
      color: 0xdbe9f8,
      size: 0.16,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.precipPoints = new THREE.Points(precipGeom, this.precipMaterial);
    this.precipPoints.frustumCulled = false;
    scene.add(this.precipPoints);
  }

  public update(
    dtSec: number,
    riderLocalPos: THREE.Vector3,
    riderForward: THREE.Vector3,
    elevationM: number,
    structure: StructureType,
    weather: WeatherState,
  ): void {
    // Keep sky dome centered on rider
    this.skyMesh.position.copy(riderLocalPos);

    // Solar arc from timeOfDayHours (6:00 sunrise -> 13:00 solar noon -> 20:00 sunset in Swiss summer)
    const sunAngle = ((weather.timeOfDayHours - 6.0) / 14.0) * Math.PI;
    const elevRad = Math.sin(sunAngle) * 1.05; // Peak ~60 deg
    const azimRad = Math.PI * 0.65 + (weather.timeOfDayHours - 6.0) * 0.15;

    this.sunDir.set(
      Math.cos(elevRad) * Math.sin(azimRad),
      Math.sin(elevRad),
      -Math.cos(elevRad) * Math.cos(azimRad),
    ).normalize();

    const daylight = THREE.MathUtils.clamp((this.sunDir.y + 0.08) / 0.35, 0, 1);
    const golden = THREE.MathUtils.clamp(1.0 - Math.abs(this.sunDir.y - 0.12) * 5.0, 0, 1);
    const overcast = weather.cloudCover;

    const dayTop = new THREE.Color(0x1b56a3).lerp(new THREE.Color(0x5d6772), overcast * 0.85);
    const nightTop = new THREE.Color(0x050914);
    const topColor = nightTop.clone().lerp(dayTop, daylight);

    const dayHorizon = new THREE.Color(0xb4d4ee)
      .lerp(new THREE.Color(0x88939e), overcast * 0.8)
      .lerp(new THREE.Color(0xf49c5d), golden * (1 - overcast * 0.6) * 0.7);
    const nightHorizon = new THREE.Color(0x0c1424);
    const horizonColor = nightHorizon.clone().lerp(dayHorizon, daylight);

    const sunColor = new THREE.Color(0xfff5e0).lerp(new THREE.Color(0xff8c42), golden * 0.75);

    this.skyMaterial.uniforms['uTopColor']!.value.copy(topColor);
    this.skyMaterial.uniforms['uHorizonColor']!.value.copy(horizonColor);
    this.skyMaterial.uniforms['uSunDir']!.value.copy(this.sunDir);
    this.skyMaterial.uniforms['uSunColor']!.value.copy(sunColor);
    this.skyMaterial.uniforms['uCloudCover']!.value = overcast;

    // Position sun shadow frustum around cyclist
    const inTunnel = structure === 'tunnel';
    const sunIntensity = inTunnel
      ? 0.05
      : daylight * (2.8 - overcast * 1.85);
    this.sunLight.intensity = sunIntensity;
    this.sunLight.color.copy(sunColor);
    this.sunLight.position.copy(riderLocalPos).addScaledVector(this.sunDir, 150);
    this.sunLight.target.position.copy(riderLocalPos);
    this.sunLight.target.updateMatrixWorld();

    this.hemiLight.intensity = inTunnel ? 0.25 : 0.22 + daylight * (0.85 - overcast * 0.25);
    this.hemiLight.color.copy(horizonColor);

    // Bike headlight turns on automatically in tunnels or night/dusk
    const needHeadlight = inTunnel || daylight < 0.35;
    this.headlight.intensity = needHeadlight ? (inTunnel ? 45 : (1 - daylight) * 55) : 0;
    this.headlight.position.set(riderLocalPos.x, riderLocalPos.y + 1.05, riderLocalPos.z);
    this.headlight.target.position
      .copy(riderLocalPos)
      .addScaledVector(riderForward, 26)
      .add(new THREE.Vector3(0, 0.2, 0));
    this.headlight.target.updateMatrixWorld();

    // Altitude-stratified Swiss valley fog (Hochnebel): fades cleanly as you climb above fogTopElevationM!
    const heightAboveFog = elevationM - weather.fogTopElevationM;
    const valleyFogFactor = THREE.MathUtils.clamp(1 - heightAboveFog / 180, 0, 1);
    const effectiveFog = inTunnel
      ? 0.012
      : 0.00012 + weather.fogDensity * valleyFogFactor * 0.0065;
    this.fog.density = effectiveFog;
    this.fog.color.copy(inTunnel ? new THREE.Color(0x181a1e) : horizonColor);

    // Update rain / snow particles (automatically switches to snow above freezingLevelM!)
    const precipIntensity = inTunnel || structure === 'gallery' ? 0 : weather.precipitationMmH;
    const isSnow = elevationM >= weather.freezingLevelM;
    if (precipIntensity > 0.05) {
      this.precipPoints.visible = true;
      this.precipMaterial.opacity = Math.min(0.85, 0.25 + precipIntensity * 0.06);
      this.precipMaterial.size = isSnow ? 0.26 : 0.14;
      this.precipMaterial.color.setHex(isSnow ? 0xffffff : 0xcadbf0);

      const fallSpeed = isSnow ? 2.6 : 16.0;
      const windRad = (weather.windFromDeg * Math.PI) / 180;
      const wx = -Math.sin(windRad) * weather.windSpeedMs * 0.35;
      const wz = Math.cos(windRad) * weather.windSpeedMs * 0.35;

      const arr = this.precipPositions;
      for (let i = 0; i < PRECIP_COUNT; i++) {
        let px = arr[i * 3]! + wx * dtSec;
        let py = arr[i * 3 + 1]! - fallSpeed * dtSec;
        let pz = arr[i * 3 + 2]! + wz * dtSec;

        if (py < 0) py += 28;
        if (px > 30) px -= 60;
        else if (px < -30) px += 60;
        if (pz > 30) pz -= 60;
        else if (pz < -30) pz += 60;

        arr[i * 3] = px;
        arr[i * 3 + 1] = py;
        arr[i * 3 + 2] = pz;
      }
      this.precipPoints.position.set(riderLocalPos.x, riderLocalPos.y, riderLocalPos.z);
      (this.precipPoints.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate =
        true;
    } else {
      this.precipPoints.visible = false;
    }
  }

  public dispose(): void {
    this.skyMesh.geometry.dispose();
    this.skyMaterial.dispose();
    this.precipPoints.geometry.dispose();
    this.precipMaterial.dispose();
  }
}
