import * as THREE from 'three';

export type CameraMode = 'cockpit' | 'chase' | 'drone';

/**
 * Manages the 3 camera modes (First-Person Cockpit, 3rd-Person Chase, Scenic Alpine Drone)
 * plus a stylized road cyclist avatar visible in external cameras.
 */
export class CameraRig {
  public readonly camera: THREE.PerspectiveCamera;
  public readonly riderGroup = new THREE.Group();

  private mode: CameraMode = 'cockpit';
  private droneAngle = 0;
  private readonly smoothCamPos = new THREE.Vector3();
  private readonly smoothLookAt = new THREE.Vector3();
  private initialized = false;

  // Avatar wheel & crank animation parts
  private readonly frontWheel: THREE.Mesh;
  private readonly rearWheel: THREE.Mesh;
  private readonly leftPedalArm: THREE.Object3D;
  private wheelAngle = 0;
  private crankAngle = 0;

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(62, aspect, 0.15, 45_000);
    this.riderGroup.name = 'CyclistAvatar';

    const frameMat = new THREE.MeshStandardMaterial({
      color: 0xd92b2b, // Swiss racing red carbon frame
      roughness: 0.3,
      metalness: 0.4,
    });
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x1a1c20, roughness: 0.85 });
    const kitMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.7 });
    const jerseyMat = new THREE.MeshStandardMaterial({ color: 0xe11d48, roughness: 0.65 });
    const helmetMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.35 });

    // Wheels (700c radius ~0.34m)
    const wheelGeom = new THREE.TorusGeometry(0.34, 0.025, 10, 24);
    this.rearWheel = new THREE.Mesh(wheelGeom, tireMat);
    this.rearWheel.position.set(0, 0.34, 0.52);
    this.rearWheel.rotation.y = Math.PI / 2;
    this.rearWheel.castShadow = true;

    this.frontWheel = new THREE.Mesh(wheelGeom, tireMat);
    this.frontWheel.position.set(0, 0.34, -0.52);
    this.frontWheel.rotation.y = Math.PI / 2;
    this.frontWheel.castShadow = true;

    // Frame triangle
    const tubeGeom = new THREE.CylinderGeometry(0.022, 0.022, 0.95, 8);
    const topTube = new THREE.Mesh(tubeGeom, frameMat);
    topTube.position.set(0, 0.76, 0);
    topTube.rotation.x = Math.PI / 2;

    const seatTube = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.62, 8), frameMat);
    seatTube.position.set(0, 0.62, 0.18);
    seatTube.rotation.x = -0.25;

    const fork = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.6, 8), frameMat);
    fork.position.set(0, 0.56, -0.44);
    fork.rotation.x = 0.28;

    const handlebar = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.42, 8), tireMat);
    handlebar.position.set(0, 0.88, -0.42);
    handlebar.rotation.z = Math.PI / 2;

    // Stylized rider torso & helmet
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.14, 0.42, 6, 12), jerseyMat);
    torso.position.set(0, 1.24, 0.05);
    torso.rotation.x = 0.72;
    torso.castShadow = true;

    const shorts = new THREE.Mesh(new THREE.SphereGeometry(0.15, 10, 10), kitMat);
    shorts.position.set(0, 0.98, 0.26);

    const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.115, 12, 10), helmetMat);
    helmet.position.set(0, 1.48, -0.22);
    helmet.scale.set(0.95, 0.88, 1.15);
    helmet.castShadow = true;

    this.leftPedalArm = new THREE.Object3D();
    this.leftPedalArm.position.set(0, 0.34, 0.05);

    this.riderGroup.add(
      this.rearWheel,
      this.frontWheel,
      topTube,
      seatTube,
      fork,
      handlebar,
      torso,
      shorts,
      helmet,
      this.leftPedalArm,
    );
  }

  public setMode(mode: CameraMode): void {
    this.mode = mode;
    this.riderGroup.visible = mode !== 'cockpit';
  }

  public getMode(): CameraMode {
    return this.mode;
  }

  public resize(width: number, height: number): void {
    this.camera.aspect = Math.max(0.1, width / Math.max(1, height));
    this.camera.updateProjectionMatrix();
  }

  public resetSmoothing(): void {
    this.initialized = false;
  }

  public update(
    dtSec: number,
    riderPos: THREE.Vector3,
    forward: THREE.Vector3,
    right: THREE.Vector3,
    speedMs: number,
    cadenceRpm: number,
    leanAngleRad: number,
  ): void {
    // Orient rider avatar along road tangent (-Z local is forward)
    const yaw = Math.atan2(-forward.x, -forward.z);
    const pitch = Math.asin(THREE.MathUtils.clamp(forward.y, -0.5, 0.5));
    this.riderGroup.position.copy(riderPos);
    this.riderGroup.rotation.order = 'YXZ';
    this.riderGroup.rotation.set(pitch, yaw, -leanAngleRad);
    this.riderGroup.visible = this.mode !== 'cockpit';

    // Spin wheels & crank
    this.wheelAngle -= (speedMs / 0.34) * dtSec;
    this.crankAngle -= ((cadenceRpm * Math.PI * 2) / 60) * dtSec;
    this.frontWheel.rotation.x = this.wheelAngle;
    this.rearWheel.rotation.x = this.wheelAngle;
    this.leftPedalArm.rotation.x = this.crankAngle;

    // Slight dynamic FOV boost on fast descents for visceral speed feel
    const targetFov = this.mode === 'cockpit' ? 62 + Math.min(10, speedMs * 0.32) : 58;
    this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dtSec * 4);
    this.camera.updateProjectionMatrix();

    const desiredPos = new THREE.Vector3();
    const desiredLook = new THREE.Vector3();

    if (this.mode === 'cockpit') {
      // Cyclist eye level (1.42m above road, slight right lane positioning on Swiss roads)
      desiredPos
        .copy(riderPos)
        .addScaledVector(right, 0.65)
        .add(new THREE.Vector3(0, 1.42, 0));
      desiredLook
        .copy(desiredPos)
        .addScaledVector(forward, 32)
        .add(new THREE.Vector3(0, -0.35, 0));
    } else if (this.mode === 'chase') {
      desiredPos
        .copy(riderPos)
        .addScaledVector(forward, -4.8)
        .addScaledVector(right, 0.4)
        .add(new THREE.Vector3(0, 2.35, 0));
      desiredLook
        .copy(riderPos)
        .addScaledVector(forward, 18)
        .add(new THREE.Vector3(0, 1.2, 0));
    } else {
      // Scenic alpine drone circling smoothly above the pass
      this.droneAngle += dtSec * 0.16;
      const orbitR = 26;
      desiredPos.set(
        riderPos.x + Math.cos(this.droneAngle) * orbitR,
        riderPos.y + 15.5,
        riderPos.z + Math.sin(this.droneAngle) * orbitR,
      );
      desiredLook.copy(riderPos).addScaledVector(forward, 12).add(new THREE.Vector3(0, 1.5, 0));
    }

    if (!this.initialized) {
      this.smoothCamPos.copy(desiredPos);
      this.smoothLookAt.copy(desiredLook);
      this.initialized = true;
    } else {
      const alpha = this.mode === 'cockpit' ? 1 - Math.exp(-dtSec * 14) : 1 - Math.exp(-dtSec * 6);
      this.smoothCamPos.lerp(desiredPos, alpha);
      this.smoothLookAt.lerp(desiredLook, alpha);
    }

    this.camera.position.copy(this.smoothCamPos);
    this.camera.lookAt(this.smoothLookAt);

    // Subtle realistic corner banking roll in first-person cockpit
    if (this.mode === 'cockpit') {
      this.camera.rotateZ(-leanAngleRad * 0.42);
    }
  }
}
