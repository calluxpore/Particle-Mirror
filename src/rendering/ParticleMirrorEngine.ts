import * as THREE from 'three';
import { COLOR_SCENES } from '../scenes/colorScenes';
import type { ColorScene, InstallationMode, VisionSnapshot } from '../types/installation';
import {
  MAIN_PARTICLE_FRAGMENT,
  MAIN_PARTICLE_VERTEX,
  TRAIL_PARTICLE_FRAGMENT,
  TRAIL_PARTICLE_VERTEX,
} from './particleShaders';

const MAX_PIXEL_RATIO = 1.5;
const IDLE_TIMEOUT_MS = 10_000;
const MAIN_PARTICLE_COUNT = 7500;
const BG_PARTICLE_COUNT = 1800;
const TRAIL_POOL_COUNT = 2400;
const EDGE_PARTICLE_RATIO = 0.3;

interface EngineStateSnapshot {
  mode: InstallationMode;
  presenceBlend: number;
  idleCountdownSec: number;
  sceneIndex: number;
  scene: ColorScene;
  pixelRatio: number;
  canvasWidth: number;
  canvasHeight: number;
  particleCount: number;
}

export class ParticleMirrorEngine {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;

  private canvasWidth = 1;
  private canvasHeight = 1;
  private pixelRatio = 1;
  private videoAspect = 16 / 9;

  // World plane visible dimensions at z = 0
  private viewWorldW = 16;
  private viewWorldH = 9;

  // Installation state
  private mode: InstallationMode = 'IDLE';
  private presenceBlend = 0;
  private lastPersonSeenAt = -IDLE_TIMEOUT_MS * 2;
  private idleCountdownSec = 0;
  private latestSnapshot: VisionSnapshot | null = null;

  // Colour scene state
  private sceneIndex = 0;
  private readonly currentBg = new THREE.Color(COLOR_SCENES[0].background);
  private readonly targetBg = new THREE.Color(COLOR_SCENES[0].background);
  private readonly currentPrimary = new THREE.Color(COLOR_SCENES[0].primary);
  private readonly targetPrimary = new THREE.Color(COLOR_SCENES[0].primary);
  private readonly currentSecondary = new THREE.Color(COLOR_SCENES[0].secondary);
  private readonly targetSecondary = new THREE.Color(COLOR_SCENES[0].secondary);
  private readonly currentAccent = new THREE.Color(COLOR_SCENES[0].accent);
  private readonly targetAccent = new THREE.Color(COLOR_SCENES[0].accent);
  private readonly currentTrailA = new THREE.Color(COLOR_SCENES[0].trailA);
  private readonly targetTrailA = new THREE.Color(COLOR_SCENES[0].trailA);
  private readonly currentTrailB = new THREE.Color(COLOR_SCENES[0].trailB);
  private readonly targetTrailB = new THREE.Color(COLOR_SCENES[0].trailB);
  private wavePulse = 0;

  // Main silhouette / ambient layer
  private readonly mainGeom: THREE.BufferGeometry;
  private readonly mainMat: THREE.ShaderMaterial;
  private readonly mainPoints: THREE.Points;
  private readonly mainPos = new Float32Array(MAIN_PARTICLE_COUNT * 3);
  private readonly mainVel = new Float32Array(MAIN_PARTICLE_COUNT * 3);
  private readonly mainHome = new Float32Array(MAIN_PARTICLE_COUNT * 3);
  private readonly mainSize = new Float32Array(MAIN_PARTICLE_COUNT);
  private readonly mainSeed = new Float32Array(MAIN_PARTICLE_COUNT);
  private readonly mainColorMix = new Float32Array(MAIN_PARTICLE_COUNT);
  private readonly mainIntensity = new Float32Array(MAIN_PARTICLE_COUNT);
  private readonly mainEdge = new Float32Array(MAIN_PARTICLE_COUNT);
  private readonly mainOrder = new Float32Array(MAIN_PARTICLE_COUNT);

  // Background ambient stardust layer
  private readonly bgGeom: THREE.BufferGeometry;
  private readonly bgMat: THREE.ShaderMaterial;
  private readonly bgPoints: THREE.Points;
  private readonly bgPos = new Float32Array(BG_PARTICLE_COUNT * 3);
  private readonly bgHome = new Float32Array(BG_PARTICLE_COUNT * 3);
  private readonly bgSeed = new Float32Array(BG_PARTICLE_COUNT);
  private readonly bgIntensity = new Float32Array(BG_PARTICLE_COUNT);

  // Hand trail ring buffer pool
  private readonly trailGeom: THREE.BufferGeometry;
  private readonly trailMat: THREE.ShaderMaterial;
  private readonly trailPoints: THREE.Points;
  private readonly trailPos = new Float32Array(TRAIL_POOL_COUNT * 3);
  private readonly trailVel = new Float32Array(TRAIL_POOL_COUNT * 3);
  private readonly trailAge = new Float32Array(TRAIL_POOL_COUNT);
  private readonly trailLife = new Float32Array(TRAIL_POOL_COUNT);
  private readonly trailSize = new Float32Array(TRAIL_POOL_COUNT);
  private readonly trailColorMix = new Float32Array(TRAIL_POOL_COUNT);
  private readonly trailSeed = new Float32Array(TRAIL_POOL_COUNT);
  private trailCursor = 0;

  private prevLeftHand: { x: number; y: number; active: boolean } = {
    x: 0.5,
    y: 0.5,
    active: false,
  };
  private prevRightHand: { x: number; y: number; active: boolean } = {
    x: 0.5,
    y: 0.5,
    active: false,
  };

  private elapsedSec = 0;
  private readonly tempOut = { x: 0, y: 0 };

  constructor(container: HTMLElement) {
    this.scene = new THREE.Scene();
    this.scene.background = this.currentBg;

    const width = Math.max(1, container.clientWidth || window.innerWidth);
    const height = Math.max(1, container.clientHeight || window.innerHeight);

    this.camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 100);
    this.camera.position.set(0, 0, 10);

    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      powerPreference: 'high-performance',
      alpha: false,
    });
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';

    container.appendChild(this.renderer.domElement);

    // Initialize main layer
    const mainInit = this.createMainLayer();
    this.mainGeom = mainInit.geometry;
    this.mainMat = mainInit.material;
    this.mainPoints = mainInit.points;
    this.scene.add(this.mainPoints);

    // Initialize deep background stardust layer
    const bgInit = this.createBackgroundLayer();
    this.bgGeom = bgInit.geometry;
    this.bgMat = bgInit.material;
    this.bgPoints = bgInit.points;
    this.scene.add(this.bgPoints);

    // Initialize hand trails layer
    const trailInit = this.createTrailLayer();
    this.trailGeom = trailInit.geometry;
    this.trailMat = trailInit.material;
    this.trailPoints = trailInit.points;
    this.scene.add(this.trailPoints);

    this.resize(width, height);
    this.seedAmbientHomePositions();
  }

  public resize(width: number, height: number): void {
    const safeW = Math.max(1, Math.round(width));
    const safeH = Math.max(1, Math.round(height));
    this.canvasWidth = safeW;
    this.canvasHeight = safeH;

    // Hard cap pixel ratio at 1.5
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(safeW, safeH, false);

    this.camera.aspect = safeW / safeH;
    this.camera.updateProjectionMatrix();

    const vFovRad = THREE.MathUtils.degToRad(this.camera.fov);
    this.viewWorldH = 2 * Math.tan(vFovRad / 2) * this.camera.position.z;
    this.viewWorldW = this.viewWorldH * this.camera.aspect;

    this.mainMat.uniforms.uPixelRatio.value = this.pixelRatio;
    this.bgMat.uniforms.uPixelRatio.value = this.pixelRatio;
    this.trailMat.uniforms.uPixelRatio.value = this.pixelRatio;
  }

  public setVideoAspect(width: number, height: number): void {
    if (width > 0 && height > 0) {
      this.videoAspect = width / height;
    }
  }

  public nextScene(waveOrigin?: { x: number; y: number }): ColorScene {
    this.sceneIndex = (this.sceneIndex + 1) % COLOR_SCENES.length;
    const next = COLOR_SCENES[this.sceneIndex];
    this.targetBg.set(next.background);
    this.targetPrimary.set(next.primary);
    this.targetSecondary.set(next.secondary);
    this.targetAccent.set(next.accent);
    this.targetTrailA.set(next.trailA);
    this.targetTrailB.set(next.trailB);
    this.wavePulse = 1.0;

    if (waveOrigin) {
      this.triggerWaveBurst(waveOrigin.x, waveOrigin.y);
    } else {
      this.triggerWaveBurst(0.5, 0.45);
    }

    return next;
  }

  public updateVision(snapshot: VisionSnapshot, nowMs: number): void {
    this.latestSnapshot = snapshot;

    if (snapshot.personDetected) {
      this.lastPersonSeenAt = nowMs;
      this.mode = 'ACTIVE';
      this.idleCountdownSec = IDLE_TIMEOUT_MS / 1000;
    } else if (this.mode === 'ACTIVE') {
      const elapsed = nowMs - this.lastPersonSeenAt;
      const remainingMs = Math.max(0, IDLE_TIMEOUT_MS - elapsed);
      this.idleCountdownSec = remainingMs / 1000;
      if (remainingMs <= 0) {
        this.mode = 'IDLE';
        this.prevLeftHand.active = false;
        this.prevRightHand.active = false;
      }
    } else {
      this.idleCountdownSec = 0;
    }

    // Emit hand trails when active and hands are visible
    if (this.mode === 'ACTIVE' && snapshot.personDetected) {
      this.emitHandTrail(snapshot.leftHand, this.prevLeftHand, 0.08);
      this.emitHandTrail(snapshot.rightHand, this.prevRightHand, 0.92);
    } else {
      this.prevLeftHand.active = false;
      this.prevRightHand.active = false;
    }
  }

  public render(dtSec: number, nowMs: number): void {
    const dt = Math.min(Math.max(dtSec, 0.001), 0.05);
    this.elapsedSec += dt;

    // Update idle timer even if no new webcam frame arrived
    if (this.mode === 'ACTIVE' && (!this.latestSnapshot || !this.latestSnapshot.personDetected)) {
      const elapsed = nowMs - this.lastPersonSeenAt;
      const remainingMs = Math.max(0, IDLE_TIMEOUT_MS - elapsed);
      this.idleCountdownSec = remainingMs / 1000;
      if (remainingMs <= 0) {
        this.mode = 'IDLE';
      }
    }

    const personVisibleNow =
      this.mode === 'ACTIVE' && Boolean(this.latestSnapshot && this.latestSnapshot.personDetected);
    const targetPresence = personVisibleNow ? 1.0 : 0.0;
    const blendRate = personVisibleNow ? 4.2 : 1.6;
    this.presenceBlend += (targetPresence - this.presenceBlend) * (1 - Math.exp(-blendRate * dt));

    // Smooth colour scene interpolation
    const colorRate = 1 - Math.exp(-2.6 * dt);
    this.currentBg.lerp(this.targetBg, colorRate);
    this.currentPrimary.lerp(this.targetPrimary, colorRate);
    this.currentSecondary.lerp(this.targetSecondary, colorRate);
    this.currentAccent.lerp(this.targetAccent, colorRate);
    this.currentTrailA.lerp(this.targetTrailA, colorRate);
    this.currentTrailB.lerp(this.targetTrailB, colorRate);

    this.wavePulse = Math.max(0, this.wavePulse - dt * 0.72);

    this.updateMainParticles(dt, personVisibleNow);
    this.updateBackgroundParticles(dt);
    this.updateTrailParticles(dt);

    // Push uniforms
    this.mainMat.uniforms.uTime.value = this.elapsedSec;
    this.mainMat.uniforms.uPresenceBlend.value = this.presenceBlend;
    this.mainMat.uniforms.uWavePulse.value = this.wavePulse;

    this.bgMat.uniforms.uTime.value = this.elapsedSec;
    this.bgMat.uniforms.uPresenceBlend.value = this.presenceBlend;
    this.bgMat.uniforms.uWavePulse.value = this.wavePulse * 0.55;

    this.trailMat.uniforms.uTime.value = this.elapsedSec;

    this.renderer.render(this.scene, this.camera);
  }

  public getStateSnapshot(): EngineStateSnapshot {
    return {
      mode: this.mode,
      presenceBlend: this.presenceBlend,
      idleCountdownSec: this.idleCountdownSec,
      sceneIndex: this.sceneIndex,
      scene: COLOR_SCENES[this.sceneIndex],
      pixelRatio: this.pixelRatio,
      canvasWidth: this.canvasWidth,
      canvasHeight: this.canvasHeight,
      particleCount: MAIN_PARTICLE_COUNT + BG_PARTICLE_COUNT + TRAIL_POOL_COUNT,
    };
  }

  public dispose(): void {
    this.mainGeom.dispose();
    this.mainMat.dispose();
    this.bgGeom.dispose();
    this.bgMat.dispose();
    this.trailGeom.dispose();
    this.trailMat.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement) {
      this.renderer.domElement.parentElement.removeChild(this.renderer.domElement);
    }
  }

  private normalizedToWorld(u: number, v: number, out: { x: number; y: number }): void {
    // Cover-mode mapping preserves webcam aspect ratio on any viewport shape
    const canvasAspect = this.canvasWidth / this.canvasHeight;
    let scaleX = 1;
    let scaleY = 1;
    if (canvasAspect > this.videoAspect) {
      scaleY = canvasAspect / this.videoAspect;
    } else {
      scaleX = this.videoAspect / canvasAspect;
    }
    out.x = (u - 0.5) * this.viewWorldW * scaleX;
    out.y = (0.5 - v) * this.viewWorldH * scaleY;
  }

  private createMainLayer() {
    for (let i = 0; i < MAIN_PARTICLE_COUNT; i++) {
      const seed = Math.random();
      this.mainSeed[i] = seed;
      this.mainOrder[i] = i / MAIN_PARTICLE_COUNT;
      this.mainSize[i] = 0.08 + Math.pow(Math.random(), 2.2) * 0.24;
      this.mainColorMix[i] = Math.random();
      this.mainIntensity[i] = 0.35 + Math.random() * 0.55;
      this.mainEdge[i] = 0;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.mainPos, 3));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(this.mainSize, 1));
    geometry.setAttribute('aSeed', new THREE.BufferAttribute(this.mainSeed, 1));
    geometry.setAttribute('aColorMix', new THREE.BufferAttribute(this.mainColorMix, 1));
    geometry.setAttribute('aIntensity', new THREE.BufferAttribute(this.mainIntensity, 1));
    geometry.setAttribute('aEdge', new THREE.BufferAttribute(this.mainEdge, 1));

    const material = new THREE.ShaderMaterial({
      vertexShader: MAIN_PARTICLE_VERTEX,
      fragmentShader: MAIN_PARTICLE_FRAGMENT,
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: this.pixelRatio },
        uColorPrimary: { value: this.currentPrimary },
        uColorSecondary: { value: this.currentSecondary },
        uColorAccent: { value: this.currentAccent },
        uPresenceBlend: { value: 0 },
        uWavePulse: { value: 0 },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false;
    return { geometry, material, points };
  }

  private createBackgroundLayer() {
    const colorMix = new Float32Array(BG_PARTICLE_COUNT);
    const size = new Float32Array(BG_PARTICLE_COUNT);
    const edge = new Float32Array(BG_PARTICLE_COUNT);

    for (let i = 0; i < BG_PARTICLE_COUNT; i++) {
      const i3 = i * 3;
      const hx = (Math.random() - 0.5) * 26;
      const hy = (Math.random() - 0.5) * 16;
      const hz = -4.8 + Math.random() * 4.0;
      this.bgHome[i3] = hx;
      this.bgHome[i3 + 1] = hy;
      this.bgHome[i3 + 2] = hz;
      this.bgPos[i3] = hx;
      this.bgPos[i3 + 1] = hy;
      this.bgPos[i3 + 2] = hz;

      this.bgSeed[i] = Math.random();
      colorMix[i] = Math.random();
      size[i] = 0.06 + Math.pow(Math.random(), 2.8) * 0.22;
      this.bgIntensity[i] = 0.16 + Math.random() * 0.34;
      edge[i] = 0;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.bgPos, 3));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geometry.setAttribute('aSeed', new THREE.BufferAttribute(this.bgSeed, 1));
    geometry.setAttribute('aColorMix', new THREE.BufferAttribute(colorMix, 1));
    geometry.setAttribute('aIntensity', new THREE.BufferAttribute(this.bgIntensity, 1));
    geometry.setAttribute('aEdge', new THREE.BufferAttribute(edge, 1));

    const material = new THREE.ShaderMaterial({
      vertexShader: MAIN_PARTICLE_VERTEX,
      fragmentShader: MAIN_PARTICLE_FRAGMENT,
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: this.pixelRatio },
        uColorPrimary: { value: this.currentPrimary },
        uColorSecondary: { value: this.currentSecondary },
        uColorAccent: { value: this.currentAccent },
        uPresenceBlend: { value: 0 },
        uWavePulse: { value: 0 },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false;
    return { geometry, material, points };
  }

  private createTrailLayer() {
    for (let i = 0; i < TRAIL_POOL_COUNT; i++) {
      this.trailAge[i] = 1.0;
      this.trailLife[i] = 1.0;
      this.trailSize[i] = 0.2;
      this.trailColorMix[i] = 0.5;
      this.trailSeed[i] = Math.random();
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.trailPos, 3));
    geometry.setAttribute('aAge', new THREE.BufferAttribute(this.trailAge, 1));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(this.trailSize, 1));
    geometry.setAttribute('aColorMix', new THREE.BufferAttribute(this.trailColorMix, 1));
    geometry.setAttribute('aSeed', new THREE.BufferAttribute(this.trailSeed, 1));

    const material = new THREE.ShaderMaterial({
      vertexShader: TRAIL_PARTICLE_VERTEX,
      fragmentShader: TRAIL_PARTICLE_FRAGMENT,
      uniforms: {
        uPixelRatio: { value: this.pixelRatio },
        uTime: { value: 0 },
        uTrailA: { value: this.currentTrailA },
        uTrailB: { value: this.currentTrailB },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false;
    return { geometry, material, points };
  }

  private seedAmbientHomePositions(): void {
    const spreadX = Math.max(18, this.viewWorldW * 1.15);
    const spreadY = Math.max(11, this.viewWorldH * 1.15);

    for (let i = 0; i < MAIN_PARTICLE_COUNT; i++) {
      const i3 = i * 3;
      const hx = (Math.random() - 0.5) * spreadX;
      const hy = (Math.random() - 0.5) * spreadY;
      const hz = (Math.random() - 0.5) * 4.5 - 0.3;

      this.mainHome[i3] = hx;
      this.mainHome[i3 + 1] = hy;
      this.mainHome[i3 + 2] = hz;

      this.mainPos[i3] = hx;
      this.mainPos[i3 + 1] = hy;
      this.mainPos[i3 + 2] = hz;
    }

    (this.mainGeom.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  private updateMainParticles(dt: number, personVisibleNow: boolean): void {
    const snap = this.latestSnapshot;
    const hasFg = personVisibleNow && snap !== null && snap.fgCount > 0;
    const hasEdge = personVisibleNow && snap !== null && snap.edgeCount > 0;
    const edgeCutoff = Math.floor(MAIN_PARTICLE_COUNT * EDGE_PARTICLE_RATIO);
    const t = this.elapsedSec;

    const damping = Math.exp(-(personVisibleNow ? 6.8 : 2.8) * dt);
    const springStrength = personVisibleNow ? 18.0 : 2.8;
    const ambientIntensityBase = 0.28 + (1.0 - this.presenceBlend) * 0.42;

    for (let i = 0; i < MAIN_PARTICLE_COUNT; i++) {
      const i3 = i * 3;
      const seed = this.mainSeed[i];

      let tx: number;
      let ty: number;
      let tz: number;
      let targetIntensity: number;
      let targetEdge: number;

      if (hasFg && snap) {
        const isEdgeSlot = hasEdge && i < edgeCutoff;
        if (isEdgeSlot) {
          const idx = Math.floor((i / edgeCutoff) * snap.edgeCount) % snap.edgeCount;
          this.normalizedToWorld(snap.edgePointsX[idx], snap.edgePointsY[idx], this.tempOut);
          tx = this.tempOut.x + Math.sin(t * 2.1 + seed * 31.0) * 0.035;
          ty = this.tempOut.y + Math.cos(t * 1.9 + seed * 23.0) * 0.035;
          tz = 0.35 + (seed - 0.5) * 0.45;
          targetIntensity = 1.28 + seed * 0.22;
          targetEdge = 1.0;
          this.mainColorMix[i] =
            this.mainColorMix[i] * 0.94 + (0.62 + 0.38 * Math.sin(t * 0.9 + seed * 12.0)) * 0.06;
        } else {
          const fillSlot = i - (hasEdge ? edgeCutoff : 0);
          const fillTotal = MAIN_PARTICLE_COUNT - (hasEdge ? edgeCutoff : 0);
          const idx = Math.floor((fillSlot / fillTotal) * snap.fgCount) % snap.fgCount;
          const u = snap.fgPointsX[idx];
          const v = snap.fgPointsY[idx];
          this.normalizedToWorld(u, v, this.tempOut);
          tx = this.tempOut.x + Math.sin(t * 1.4 + seed * 29.0) * 0.07;
          ty = this.tempOut.y + Math.cos(t * 1.2 + seed * 17.0) * 0.07;
          tz = (seed - 0.5) * 0.75 + Math.sin(v * 6.0 + t * 1.6) * 0.14;
          targetIntensity = 0.78 + seed * 0.42;
          targetEdge = 0.0;
          const spatialMix = Math.max(0, Math.min(1, v * 0.85 + Math.sin(u * 5.0 + t * 0.4) * 0.15));
          this.mainColorMix[i] = this.mainColorMix[i] * 0.92 + spatialMix * 0.08;
        }
      } else {
        // Organic idle wave field or soft dispersal during the 10-second return countdown
        const hx = this.mainHome[i3];
        const hy = this.mainHome[i3 + 1];
        const hz = this.mainHome[i3 + 2];

        const waveX = Math.sin(hy * 0.36 + t * 0.42 + seed * 2.0) * 1.15;
        const waveY = Math.cos(hx * 0.28 + t * 0.35 + seed * 2.4) * 0.85;
        const waveZ = Math.sin((hx + hy) * 0.22 + t * 0.5) * 0.9;

        const disperseLift = this.mode === 'ACTIVE' ? 0.65 * Math.sin(t * 0.9 + seed * 8.0) : 0;

        tx = hx + waveX;
        ty = hy + waveY + disperseLift;
        tz = hz + waveZ;
        targetIntensity = ambientIntensityBase * (0.65 + 0.7 * seed);
        targetEdge = 0.0;
      }

      const px = this.mainPos[i3];
      const py = this.mainPos[i3 + 1];
      const pz = this.mainPos[i3 + 2];

      let vx = (this.mainVel[i3] + (tx - px) * springStrength * dt) * damping;
      let vy = (this.mainVel[i3 + 1] + (ty - py) * springStrength * dt) * damping;
      let vz = (this.mainVel[i3 + 2] + (tz - pz) * springStrength * dt) * damping;

      // Subtle living drift when idle or loosening
      if (!hasFg) {
        vx += Math.sin(py * 0.55 + t * 0.7 + seed * 10.0) * 0.22 * dt;
        vy += Math.cos(px * 0.45 + t * 0.6 + seed * 13.0) * 0.18 * dt;
      }

      this.mainVel[i3] = vx;
      this.mainVel[i3 + 1] = vy;
      this.mainVel[i3 + 2] = vz;

      this.mainPos[i3] = px + vx * dt;
      this.mainPos[i3 + 1] = py + vy * dt;
      this.mainPos[i3 + 2] = pz + vz * dt;

      const lerpI = personVisibleNow ? 0.16 : 0.07;
      this.mainIntensity[i] += (targetIntensity - this.mainIntensity[i]) * lerpI;
      this.mainEdge[i] += (targetEdge - this.mainEdge[i]) * 0.15;
    }

    (this.mainGeom.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.mainGeom.attributes.aColorMix as THREE.BufferAttribute).needsUpdate = true;
    (this.mainGeom.attributes.aIntensity as THREE.BufferAttribute).needsUpdate = true;
    (this.mainGeom.attributes.aEdge as THREE.BufferAttribute).needsUpdate = true;
  }

  private updateBackgroundParticles(_dt: number): void {
    const t = this.elapsedSec;
    const dimFactor = 1.0 - this.presenceBlend * 0.42;

    for (let i = 0; i < BG_PARTICLE_COUNT; i++) {
      const i3 = i * 3;
      const seed = this.bgSeed[i];
      this.bgPos[i3] = this.bgHome[i3] + Math.sin(t * 0.18 + seed * 18.0) * 0.65;
      this.bgPos[i3 + 1] = this.bgHome[i3 + 1] + Math.cos(t * 0.15 + seed * 14.0) * 0.55;
      this.bgPos[i3 + 2] = this.bgHome[i3 + 2];
      this.bgIntensity[i] = (0.14 + 0.34 * seed) * dimFactor;
    }

    (this.bgGeom.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.bgGeom.attributes.aIntensity as THREE.BufferAttribute).needsUpdate = true;
  }

  private emitHandTrail(
    hand: { x: number; y: number; vx: number; vy: number; speed: number; active: boolean },
    prev: { x: number; y: number; active: boolean },
    colorMixBase: number
  ): void {
    if (!hand.active) {
      prev.active = false;
      return;
    }

    const speed = Math.min(hand.speed, 3.0);
    const count = Math.min(28, Math.max(4, Math.floor(4 + speed * 16)));

    const startX = prev.active ? prev.x : hand.x;
    const startY = prev.active ? prev.y : hand.y;

    for (let i = 0; i < count; i++) {
      const lerpT = count > 1 ? i / (count - 1) : 1;
      const u = startX + (hand.x - startX) * lerpT;
      const v = startY + (hand.y - startY) * lerpT;
      this.normalizedToWorld(u, v, this.tempOut);

      const spread = 0.08 + speed * 0.08;
      const angle = Math.random() * Math.PI * 2;
      const radius = Math.random() * spread;

      const idx = this.trailCursor;
      const i3 = idx * 3;
      this.trailCursor = (this.trailCursor + 1) % TRAIL_POOL_COUNT;

      this.trailPos[i3] = this.tempOut.x + Math.cos(angle) * radius;
      this.trailPos[i3 + 1] = this.tempOut.y + Math.sin(angle) * radius;
      this.trailPos[i3 + 2] = 0.65 + (Math.random() - 0.5) * 0.25;

      const burstVel = 0.35 + speed * 0.65;
      this.trailVel[i3] = hand.vx * 0.8 + Math.cos(angle) * burstVel * Math.random();
      this.trailVel[i3 + 1] = -hand.vy * 0.8 + Math.sin(angle) * burstVel * Math.random() + 0.35;
      this.trailVel[i3 + 2] = (Math.random() - 0.5) * 0.7;

      this.trailAge[idx] = 0.0;
      this.trailLife[idx] = 0.85 + Math.random() * 0.65;
      this.trailSize[idx] = 0.22 + Math.random() * 0.34;
      this.trailColorMix[idx] = Math.max(
        0,
        Math.min(1, colorMixBase + (Math.random() - 0.5) * 0.26)
      );
      this.trailSeed[idx] = Math.random();
    }

    prev.x = hand.x;
    prev.y = hand.y;
    prev.active = true;
  }

  private triggerWaveBurst(u: number, v: number): void {
    this.normalizedToWorld(u, v, this.tempOut);
    const originX = this.tempOut.x;
    const originY = this.tempOut.y;

    const burstCount = 150;
    for (let i = 0; i < burstCount; i++) {
      const idx = this.trailCursor;
      const i3 = idx * 3;
      this.trailCursor = (this.trailCursor + 1) % TRAIL_POOL_COUNT;

      const angle = (i / burstCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.25;
      const speed = 1.6 + Math.random() * 4.8;

      this.trailPos[i3] = originX + Math.cos(angle) * 0.1;
      this.trailPos[i3 + 1] = originY + Math.sin(angle) * 0.1;
      this.trailPos[i3 + 2] = 0.8 + (Math.random() - 0.5) * 0.6;

      this.trailVel[i3] = Math.cos(angle) * speed;
      this.trailVel[i3 + 1] = Math.sin(angle) * speed;
      this.trailVel[i3 + 2] = (Math.random() - 0.5) * 1.4;

      this.trailAge[idx] = 0.0;
      this.trailLife[idx] = 1.0 + Math.random() * 0.8;
      this.trailSize[idx] = 0.28 + Math.random() * 0.42;
      this.trailColorMix[idx] = Math.random();
      this.trailSeed[idx] = Math.random();
    }
  }

  private updateTrailParticles(dt: number): void {
    const drag = Math.exp(-2.1 * dt);
    const t = this.elapsedSec;

    for (let i = 0; i < TRAIL_POOL_COUNT; i++) {
      const age = this.trailAge[i];
      if (age >= 1.0) continue;

      const nextAge = age + dt / this.trailLife[i];
      if (nextAge >= 1.0) {
        this.trailAge[i] = 1.0;
        continue;
      }

      this.trailAge[i] = nextAge;
      const i3 = i * 3;
      const seed = this.trailSeed[i];

      let vx = this.trailVel[i3] * drag;
      let vy = this.trailVel[i3 + 1] * drag;
      let vz = this.trailVel[i3 + 2] * drag;

      // Gentle upward buoyant swirl
      vx += Math.sin(t * 3.2 + seed * 20.0 + nextAge * 4.0) * 0.65 * dt;
      vy += (0.55 + Math.cos(t * 2.8 + seed * 15.0) * 0.35) * dt;

      this.trailVel[i3] = vx;
      this.trailVel[i3 + 1] = vy;
      this.trailVel[i3 + 2] = vz;

      this.trailPos[i3] += vx * dt;
      this.trailPos[i3 + 1] += vy * dt;
      this.trailPos[i3 + 2] += vz * dt;
    }

    (this.trailGeom.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.trailGeom.attributes.aAge as THREE.BufferAttribute).needsUpdate = true;
    (this.trailGeom.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;
    (this.trailGeom.attributes.aColorMix as THREE.BufferAttribute).needsUpdate = true;
  }
}
