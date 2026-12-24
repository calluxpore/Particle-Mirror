import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { COLOR_SCENES } from '../scenes/colorScenes';
import type { ColorScene, InstallationMode, VisionSnapshot } from '../types/installation';
import { sampleIdleRibbonTarget } from './flowField';
import { HandRibbonMesh } from './HandRibbonMesh';
import {
  BACKDROP_FRAGMENT,
  BACKDROP_VERTEX,
  BG_PARTICLE_VERTEX,
  FILAMENT_FRAGMENT,
  FILAMENT_VERTEX,
  MAIN_PARTICLE_FRAGMENT,
  MAIN_PARTICLE_VERTEX,
  RIBBON_FRAGMENT,
  RIBBON_VERTEX,
  TRAIL_PARTICLE_FRAGMENT,
  TRAIL_PARTICLE_VERTEX,
} from './particleShaders';

const MAX_PIXEL_RATIO = 1.5;
const IDLE_TIMEOUT_MS = 10_000;
const MAIN_PARTICLE_COUNT = 4800;
const BG_PARTICLE_COUNT = 600;
const TRAIL_POOL_COUNT = 900;

const EDGE_RATIO = 0.32;
const FILL_RATIO = 0.53;
const GOLDEN_RATIO = 0.61803398875;
const WAVE_SWEEP_DURATION_SEC = 1.35;
const ARC_DISTANCE_THRESHOLD = 0.17;

const CONSTELLATION_PAIRS: ReadonlyArray<[number, number]> = [
  [11, 12],
  [11, 13],
  [13, 15],
  [12, 14],
  [14, 16],
  [11, 23],
  [12, 24],
  [23, 24],
  [15, 19],
  [15, 17],
  [16, 20],
  [16, 18],
];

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
  bloomEnabled: boolean;
  energyArcActive: boolean;
}

export class ParticleMirrorEngine {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;

  // Lazily allocated ONLY when the user toggles extra HDR post-bloom (B key)
  private composer: EffectComposer | null = null;
  private bloomPass: UnrealBloomPass | null = null;

  private canvasWidth = 1;
  private canvasHeight = 1;
  private pixelRatio = 1;
  private adaptiveScaleCap = MAX_PIXEL_RATIO;
  private lowFpsAccumSec = 0;
  private videoAspect = 16 / 9;

  private viewWorldW = 16;
  private viewWorldH = 9;
  private mapScaleX = 16;
  private mapScaleY = 9;

  // Installation state
  private mode: InstallationMode = 'IDLE';
  private presenceBlend = 0;
  private lastPersonSeenAt = -IDLE_TIMEOUT_MS * 2;
  private idleCountdownSec = 0;
  private latestSnapshot: VisionSnapshot | null = null;
  // Default single-pass WebGL rendering (native optical bloom shaders) for locked 60+ FPS
  private bloomEnabled = false;
  private energyArcActive = false;
  private audioEnergy = 0;

  // Pointer idle ripple
  private pointerU = 0.5;
  private pointerV = 0.5;
  private pointerLastMoveAt = -5000;

  // Colour scene interpolation + wave sweep state
  private sceneIndex = 0;
  private readonly prevBg = new THREE.Color(COLOR_SCENES[0].background);
  private readonly currentBg = new THREE.Color(COLOR_SCENES[0].background);
  private readonly targetBg = new THREE.Color(COLOR_SCENES[0].background);

  private readonly prevNebulaA = new THREE.Color(COLOR_SCENES[0].nebulaA);
  private readonly currentNebulaA = new THREE.Color(COLOR_SCENES[0].nebulaA);
  private readonly targetNebulaA = new THREE.Color(COLOR_SCENES[0].nebulaA);

  private readonly prevNebulaB = new THREE.Color(COLOR_SCENES[0].nebulaB);
  private readonly currentNebulaB = new THREE.Color(COLOR_SCENES[0].nebulaB);
  private readonly targetNebulaB = new THREE.Color(COLOR_SCENES[0].nebulaB);

  private readonly prevPrimary = new THREE.Color(COLOR_SCENES[0].primary);
  private readonly currentPrimary = new THREE.Color(COLOR_SCENES[0].primary);
  private readonly targetPrimary = new THREE.Color(COLOR_SCENES[0].primary);

  private readonly prevSecondary = new THREE.Color(COLOR_SCENES[0].secondary);
  private readonly currentSecondary = new THREE.Color(COLOR_SCENES[0].secondary);
  private readonly targetSecondary = new THREE.Color(COLOR_SCENES[0].secondary);

  private readonly prevAccent = new THREE.Color(COLOR_SCENES[0].accent);
  private readonly currentAccent = new THREE.Color(COLOR_SCENES[0].accent);
  private readonly targetAccent = new THREE.Color(COLOR_SCENES[0].accent);

  private readonly currentTrailA = new THREE.Color(COLOR_SCENES[0].trailA);
  private readonly targetTrailA = new THREE.Color(COLOR_SCENES[0].trailA);
  private readonly currentTrailB = new THREE.Color(COLOR_SCENES[0].trailB);
  private readonly targetTrailB = new THREE.Color(COLOR_SCENES[0].trailB);

  private readonly currentRibbonA = new THREE.Color(COLOR_SCENES[0].ribbonA);
  private readonly targetRibbonA = new THREE.Color(COLOR_SCENES[0].ribbonA);
  private readonly currentRibbonB = new THREE.Color(COLOR_SCENES[0].ribbonB);
  private readonly targetRibbonB = new THREE.Color(COLOR_SCENES[0].ribbonB);

  private targetBloomStrength = COLOR_SCENES[0].bloomStrength;
  private waveSweep = 1.0;
  private wavePulse = 0;
  private readonly waveOriginUv = new THREE.Vector2(0.5, 0.5);
  private readonly waveOriginWorld = new THREE.Vector2(0, 0);

  private readonly bodyCenterUv = new THREE.Vector2(0.5, 0.5);
  private readonly bodyCenterWorld = new THREE.Vector2(0, 0);
  private readonly scratchVec2 = new THREE.Vector2();
  private readonly leftHandUv = new THREE.Vector2(0.35, 0.5);
  private readonly rightHandUv = new THREE.Vector2(0.65, 0.5);
  private leftHandActiveSmooth = 0;
  private rightHandActiveSmooth = 0;

  // Layer 1: Living atmospheric aurora backdrop
  private readonly backdropGeom: THREE.PlaneGeometry;
  private readonly backdropMat: THREE.ShaderMaterial;
  private readonly backdropMesh: THREE.Mesh;

  // Layer 2: Main silhouette / fluid-sculpture layer (aColorMix stays static on GPU)
  private readonly mainGeom: THREE.BufferGeometry;
  private readonly mainMat: THREE.ShaderMaterial;
  private readonly mainPoints: THREE.Points;
  private readonly mainPos = new Float32Array(MAIN_PARTICLE_COUNT * 3);
  private readonly mainVel = new Float32Array(MAIN_PARTICLE_COUNT * 3);
  private readonly mainSize = new Float32Array(MAIN_PARTICLE_COUNT);
  private readonly mainSeed = new Float32Array(MAIN_PARTICLE_COUNT);
  private readonly mainColorMix = new Float32Array(MAIN_PARTICLE_COUNT);
  private readonly mainIntensity = new Float32Array(MAIN_PARTICLE_COUNT);
  private readonly mainEdge = new Float32Array(MAIN_PARTICLE_COUNT);
  private readonly mainSpeed = new Float32Array(MAIN_PARTICLE_COUNT);
  private readonly mainOrder = new Float32Array(MAIN_PARTICLE_COUNT);

  // Layer 3: 100% GPU-animated depth-of-field bokeh stardust
  private readonly bgGeom: THREE.BufferGeometry;
  private readonly bgMat: THREE.ShaderMaterial;
  private readonly bgPoints: THREE.Points;

  // Layer 4: Hand ribbons + kinetic spark pool
  private readonly leftRibbon: HandRibbonMesh;
  private readonly rightRibbon: HandRibbonMesh;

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
  private activeTrailCount = 0;

  private prevLeftHand = { x: 0.5, y: 0.5, midX: 0.5, midY: 0.5, active: false };
  private prevRightHand = { x: 0.5, y: 0.5, midX: 0.5, midY: 0.5, active: false };

  // Layer 5: Gossamer pose constellation filaments
  private readonly filamentGeom: THREE.BufferGeometry;
  private readonly filamentMat: THREE.ShaderMaterial;
  private readonly filamentLines: THREE.LineSegments;
  private readonly filamentPos = new Float32Array(CONSTELLATION_PAIRS.length * 6);
  private readonly filamentAlpha = new Float32Array(CONSTELLATION_PAIRS.length * 2);

  private elapsedSec = 0;
  private readonly idleOut = { x: 0, y: 0, z: 0 };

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
      stencil: false,
    });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';

    container.appendChild(this.renderer.domElement);

    const backdrop = this.createBackdropLayer();
    this.backdropGeom = backdrop.geometry;
    this.backdropMat = backdrop.material;
    this.backdropMesh = backdrop.mesh;
    this.scene.add(this.backdropMesh);

    const bgInit = this.createBackgroundLayer();
    this.bgGeom = bgInit.geometry;
    this.bgMat = bgInit.material;
    this.bgPoints = bgInit.points;
    this.scene.add(this.bgPoints);

    const filamentInit = this.createFilamentLayer();
    this.filamentGeom = filamentInit.geometry;
    this.filamentMat = filamentInit.material;
    this.filamentLines = filamentInit.lines;
    this.scene.add(this.filamentLines);

    const mainInit = this.createMainLayer();
    this.mainGeom = mainInit.geometry;
    this.mainMat = mainInit.material;
    this.mainPoints = mainInit.points;
    this.scene.add(this.mainPoints);

    this.leftRibbon = new HandRibbonMesh(
      RIBBON_VERTEX,
      RIBBON_FRAGMENT,
      this.currentRibbonA,
      this.currentRibbonB
    );
    this.rightRibbon = new HandRibbonMesh(
      RIBBON_VERTEX,
      RIBBON_FRAGMENT,
      this.currentRibbonB,
      this.currentRibbonA
    );
    this.scene.add(this.leftRibbon.mesh);
    this.scene.add(this.rightRibbon.mesh);

    const trailInit = this.createTrailLayer();
    this.trailGeom = trailInit.geometry;
    this.trailMat = trailInit.material;
    this.trailPoints = trailInit.points;
    this.scene.add(this.trailPoints);

    this.resize(width, height);
    this.seedInitialPositions();
  }

  public resize(width: number, height: number): void {
    const safeW = Math.max(1, Math.round(width));
    const safeH = Math.max(1, Math.round(height));
    this.canvasWidth = safeW;
    this.canvasHeight = safeH;

    // Hard cap pixel ratio at 1.5 (and honor adaptive step-down to lock 60+ FPS)
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, this.adaptiveScaleCap);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(safeW, safeH, false);

    if (this.composer && this.bloomPass) {
      this.composer.setPixelRatio(this.pixelRatio);
      this.composer.setSize(safeW, safeH);
      this.bloomPass.setSize(
        Math.max(1, Math.floor(safeW * 0.25)),
        Math.max(1, Math.floor(safeH * 0.25))
      );
    }

    this.camera.aspect = safeW / safeH;
    this.camera.updateProjectionMatrix();

    const vFovRad = THREE.MathUtils.degToRad(this.camera.fov);
    this.viewWorldH = 2 * Math.tan(vFovRad / 2) * this.camera.position.z;
    this.viewWorldW = this.viewWorldH * this.camera.aspect;
    this.updateMapScales();

    const backdropDist = this.camera.position.z - -8;
    const backdropH = 2 * Math.tan(vFovRad / 2) * backdropDist * 1.06;
    const backdropW = backdropH * this.camera.aspect * 1.06;
    this.backdropMesh.scale.set(backdropW, backdropH, 1);
    this.backdropMat.uniforms.uResolution.value.set(safeW, safeH);

    this.mainMat.uniforms.uPixelRatio.value = this.pixelRatio;
    this.bgMat.uniforms.uPixelRatio.value = this.pixelRatio;
    this.trailMat.uniforms.uPixelRatio.value = this.pixelRatio;
  }

  /**
   * Adaptive quality guard: steps down pixel ratio gently if sustained FPS stays below 50
   * for >2s so even integrated laptops lock onto 60+ FPS smoothly.
   */
  public reportRenderFps(fps: number, dtSec: number): void {
    if (fps <= 0 || this.adaptiveScaleCap <= 1.0) return;
    if (fps < 50) {
      this.lowFpsAccumSec += dtSec;
      if (this.lowFpsAccumSec >= 2.0) {
        this.lowFpsAccumSec = 0;
        const nextCap = this.adaptiveScaleCap > 1.15 ? 1.15 : 1.0;
        if (nextCap < this.pixelRatio || nextCap < this.adaptiveScaleCap) {
          this.adaptiveScaleCap = nextCap;
          this.resize(this.canvasWidth, this.canvasHeight);
        }
      }
    } else {
      this.lowFpsAccumSec = Math.max(0, this.lowFpsAccumSec - dtSec * 0.5);
    }
  }

  public setVideoAspect(width: number, height: number): void {
    if (width > 0 && height > 0) {
      this.videoAspect = width / height;
      this.updateMapScales();
    }
  }

  public setPointer(u: number, v: number, nowMs: number): void {
    this.pointerU = Math.max(0, Math.min(1, u));
    this.pointerV = Math.max(0, Math.min(1, v));
    this.pointerLastMoveAt = nowMs;
  }

  public toggleBloom(): boolean {
    this.bloomEnabled = !this.bloomEnabled;
    if (this.bloomEnabled) {
      this.ensureComposer();
    }
    if (this.bloomPass) {
      this.bloomPass.enabled = this.bloomEnabled;
    }
    return this.bloomEnabled;
  }

  public setAudioEnergy(energy: number): void {
    this.audioEnergy = Math.max(0, Math.min(1, energy));
  }

  public setSceneIndex(index: number, waveOrigin?: { x: number; y: number }): ColorScene {
    const safeIdx = ((index % COLOR_SCENES.length) + COLOR_SCENES.length) % COLOR_SCENES.length;
    if (safeIdx === this.sceneIndex) {
      return COLOR_SCENES[this.sceneIndex];
    }

    this.prevBg.copy(this.currentBg);
    this.prevNebulaA.copy(this.currentNebulaA);
    this.prevNebulaB.copy(this.currentNebulaB);
    this.prevPrimary.copy(this.currentPrimary);
    this.prevSecondary.copy(this.currentSecondary);
    this.prevAccent.copy(this.currentAccent);

    this.sceneIndex = safeIdx;
    const next = COLOR_SCENES[safeIdx];

    this.targetBg.set(next.background);
    this.targetNebulaA.set(next.nebulaA);
    this.targetNebulaB.set(next.nebulaB);
    this.targetPrimary.set(next.primary);
    this.targetSecondary.set(next.secondary);
    this.targetAccent.set(next.accent);
    this.targetTrailA.set(next.trailA);
    this.targetTrailB.set(next.trailB);
    this.targetRibbonA.set(next.ribbonA);
    this.targetRibbonB.set(next.ribbonB);
    this.targetBloomStrength = next.bloomStrength;

    const originU = waveOrigin ? waveOrigin.x : 0.5;
    const originV = waveOrigin ? waveOrigin.y : 0.46;

    this.waveOriginUv.set(originU, 1 - originV);
    this.waveOriginWorld.set((originU - 0.5) * this.mapScaleX, (0.5 - originV) * this.mapScaleY);

    this.waveSweep = 0.002;
    this.wavePulse = 1.0;

    this.triggerWaveBurst(originU, originV);
    return next;
  }

  public nextScene(waveOrigin?: { x: number; y: number }): ColorScene {
    return this.setSceneIndex(this.sceneIndex + 1, waveOrigin);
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
        this.energyArcActive = false;
      }
    } else {
      this.idleCountdownSec = 0;
      this.energyArcActive = false;
    }

    if (this.mode === 'ACTIVE' && snapshot.personDetected) {
      this.emitHandTrail(snapshot.leftHand, this.prevLeftHand, 0.08);
      this.emitHandTrail(snapshot.rightHand, this.prevRightHand, 0.92);

      const lm = snapshot.landmarks;
      if (lm && lm.length >= 25) {
        const cx = (lm[11].x + lm[12].x + lm[23].x + lm[24].x) * 0.25;
        const cy = (lm[11].y + lm[12].y + lm[23].y + lm[24].y) * 0.25;
        this.scratchVec2.set(cx, 1 - cy);
        this.bodyCenterUv.lerp(this.scratchVec2, 0.22);
      }

      if (snapshot.leftHand.active && snapshot.rightHand.active) {
        const dist = Math.hypot(
          snapshot.leftHand.x - snapshot.rightHand.x,
          snapshot.leftHand.y - snapshot.rightHand.y
        );
        if (dist <= ARC_DISTANCE_THRESHOLD) {
          this.energyArcActive = true;
          this.emitHarmonicArc(snapshot.leftHand, snapshot.rightHand);
        } else {
          this.energyArcActive = false;
        }
      } else {
        this.energyArcActive = false;
      }
    } else {
      this.prevLeftHand.active = false;
      this.prevRightHand.active = false;
      this.energyArcActive = false;
    }
  }

  public render(dtSec: number, nowMs: number): void {
    const dt = Math.min(Math.max(dtSec, 0.001), 0.05);
    this.elapsedSec += dt;

    if (this.mode === 'ACTIVE' && (!this.latestSnapshot || !this.latestSnapshot.personDetected)) {
      const elapsed = nowMs - this.lastPersonSeenAt;
      const remainingMs = Math.max(0, IDLE_TIMEOUT_MS - elapsed);
      this.idleCountdownSec = remainingMs / 1000;
      if (remainingMs <= 0) {
        this.mode = 'IDLE';
        this.energyArcActive = false;
      }
    }

    const personVisibleNow =
      this.mode === 'ACTIVE' && Boolean(this.latestSnapshot && this.latestSnapshot.personDetected);
    const targetPresence = personVisibleNow ? 1.0 : 0.0;
    const blendRate = personVisibleNow ? 4.4 : 1.5;
    this.presenceBlend += (targetPresence - this.presenceBlend) * (1 - Math.exp(-blendRate * dt));

    if (this.waveSweep < 1.0) {
      this.waveSweep = Math.min(1.0, this.waveSweep + dt / WAVE_SWEEP_DURATION_SEC);
      if (this.waveSweep >= 1.0) {
        this.prevBg.copy(this.targetBg);
        this.prevNebulaA.copy(this.targetNebulaA);
        this.prevNebulaB.copy(this.targetNebulaB);
        this.prevPrimary.copy(this.targetPrimary);
        this.prevSecondary.copy(this.targetSecondary);
        this.prevAccent.copy(this.targetAccent);
      }
    }

    const colorRate = 1 - Math.exp(-3.1 * dt);
    this.currentBg.lerp(this.targetBg, colorRate);
    this.currentNebulaA.lerp(this.targetNebulaA, colorRate);
    this.currentNebulaB.lerp(this.targetNebulaB, colorRate);
    this.currentPrimary.lerp(this.targetPrimary, colorRate);
    this.currentSecondary.lerp(this.targetSecondary, colorRate);
    this.currentAccent.lerp(this.targetAccent, colorRate);
    this.currentTrailA.lerp(this.targetTrailA, colorRate);
    this.currentTrailB.lerp(this.targetTrailB, colorRate);
    this.currentRibbonA.lerp(this.targetRibbonA, colorRate);
    this.currentRibbonB.lerp(this.targetRibbonB, colorRate);

    this.wavePulse = Math.max(0, this.wavePulse - dt * 0.78);
    if (this.bloomPass && this.bloomEnabled) {
      const bloomTarget =
        this.targetBloomStrength + this.wavePulse * 0.3 + this.audioEnergy * 0.14;
      this.bloomPass.strength += (bloomTarget - this.bloomPass.strength) * (1 - Math.exp(-4.0 * dt));
    }

    const lh = this.latestSnapshot?.leftHand;
    const rh = this.latestSnapshot?.rightHand;
    const lhActive = Boolean(personVisibleNow && lh && lh.active);
    const rhActive = Boolean(personVisibleNow && rh && rh.active);

    if (lh && lhActive) {
      this.leftHandUv.set(lh.x, 1 - lh.y);
      this.leftRibbon.update(
        (lh.x - 0.5) * this.mapScaleX,
        (0.5 - lh.y) * this.mapScaleY,
        true,
        lh.speed,
        dt,
        this.elapsedSec
      );
    } else {
      this.leftRibbon.update(0, 0, false, 0, dt, this.elapsedSec);
    }

    if (rh && rhActive) {
      this.rightHandUv.set(rh.x, 1 - rh.y);
      this.rightRibbon.update(
        (rh.x - 0.5) * this.mapScaleX,
        (0.5 - rh.y) * this.mapScaleY,
        true,
        rh.speed,
        dt,
        this.elapsedSec
      );
    } else {
      this.rightRibbon.update(0, 0, false, 0, dt, this.elapsedSec);
    }

    this.leftHandActiveSmooth +=
      ((lhActive ? 1 : 0) - this.leftHandActiveSmooth) * (1 - Math.exp(-6.0 * dt));
    this.rightHandActiveSmooth +=
      ((rhActive ? 1 : 0) - this.rightHandActiveSmooth) * (1 - Math.exp(-6.0 * dt));

    if (personVisibleNow) {
      this.bodyCenterWorld.set(
        (this.bodyCenterUv.x - 0.5) * this.mapScaleX,
        (this.bodyCenterUv.y - 0.5) * this.mapScaleY
      );
    }

    const pointerIdleActive = !personVisibleNow && nowMs - this.pointerLastMoveAt < 1500;

    this.updateMainParticles(dt, personVisibleNow, pointerIdleActive);
    if (this.activeTrailCount > 0) {
      this.updateTrailParticles(dt);
    }
    this.updateFilaments(personVisibleNow);

    const sweepUniform = this.waveSweep >= 1.0 ? 1.0 : this.waveSweep;

    this.backdropMat.uniforms.uTime.value = this.elapsedSec;
    this.backdropMat.uniforms.uPresenceBlend.value = this.presenceBlend;
    this.backdropMat.uniforms.uLeftHandActive.value = this.leftHandActiveSmooth;
    this.backdropMat.uniforms.uRightHandActive.value = this.rightHandActiveSmooth;
    this.backdropMat.uniforms.uWaveProgress.value = sweepUniform;

    this.mainMat.uniforms.uTime.value = this.elapsedSec;
    this.mainMat.uniforms.uPresenceBlend.value = this.presenceBlend;
    this.mainMat.uniforms.uWavePulse.value = this.wavePulse + this.audioEnergy * 0.09;
    this.mainMat.uniforms.uWaveProgress.value = sweepUniform;

    this.bgMat.uniforms.uTime.value = this.elapsedSec;
    this.bgMat.uniforms.uPresenceBlend.value = this.presenceBlend;
    this.bgMat.uniforms.uWaveProgress.value = sweepUniform;

    this.trailMat.uniforms.uTime.value = this.elapsedSec;

    if (this.bloomEnabled && this.composer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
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
      bloomEnabled: this.bloomEnabled,
      energyArcActive: this.energyArcActive,
    };
  }

  public dispose(): void {
    this.backdropGeom.dispose();
    this.backdropMat.dispose();
    this.mainGeom.dispose();
    this.mainMat.dispose();
    this.bgGeom.dispose();
    this.bgMat.dispose();
    this.trailGeom.dispose();
    this.trailMat.dispose();
    this.filamentGeom.dispose();
    this.filamentMat.dispose();
    this.leftRibbon.dispose();
    this.rightRibbon.dispose();
    this.bloomPass?.dispose();
    this.composer?.dispose();
    this.renderer.dispose();

    if (this.renderer.domElement.parentElement) {
      this.renderer.domElement.parentElement.removeChild(this.renderer.domElement);
    }
  }

  private ensureComposer(): void {
    if (this.composer) return;
    const composer = new EffectComposer(this.renderer);
    composer.setPixelRatio(this.pixelRatio);
    composer.setSize(this.canvasWidth, this.canvasHeight);
    composer.addPass(new RenderPass(this.scene, this.camera));

    const bloomPass = new UnrealBloomPass(
      new THREE.Vector2(
        Math.max(1, Math.floor(this.canvasWidth * 0.25)),
        Math.max(1, Math.floor(this.canvasHeight * 0.25))
      ),
      COLOR_SCENES[this.sceneIndex].bloomStrength,
      0.62,
      0.22
    );
    composer.addPass(bloomPass);

    this.composer = composer;
    this.bloomPass = bloomPass;
  }

  private updateMapScales(): void {
    const canvasAspect = this.canvasWidth / Math.max(1, this.canvasHeight);
    let scaleX = 1;
    let scaleY = 1;
    if (canvasAspect > this.videoAspect) {
      scaleY = canvasAspect / this.videoAspect;
    } else {
      scaleX = this.videoAspect / canvasAspect;
    }
    this.mapScaleX = this.viewWorldW * scaleX;
    this.mapScaleY = this.viewWorldH * scaleY;
  }

  private createBackdropLayer() {
    const geometry = new THREE.PlaneGeometry(1, 1);
    const material = new THREE.ShaderMaterial({
      vertexShader: BACKDROP_VERTEX,
      fragmentShader: BACKDROP_FRAGMENT,
      uniforms: {
        uTime: { value: 0 },
        uResolution: { value: new THREE.Vector2(1280, 720) },
        uBgColor: { value: this.currentBg },
        uNebulaA: { value: this.currentNebulaA },
        uNebulaB: { value: this.currentNebulaB },
        uPrevNebulaA: { value: this.prevNebulaA },
        uPrevNebulaB: { value: this.prevNebulaB },
        uPrimaryColor: { value: this.currentPrimary },
        uAccentColor: { value: this.currentAccent },
        uBodyCenter: { value: this.bodyCenterUv },
        uLeftHand: { value: this.leftHandUv },
        uRightHand: { value: this.rightHandUv },
        uLeftHandActive: { value: 0 },
        uRightHandActive: { value: 0 },
        uPresenceBlend: { value: 0 },
        uWaveOrigin: { value: this.waveOriginUv },
        uWaveProgress: { value: 1.0 },
      },
      depthWrite: false,
      depthTest: false,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(0, 0, -8);
    mesh.renderOrder = -10;
    return { geometry, material, mesh };
  }

  private createMainLayer() {
    for (let i = 0; i < MAIN_PARTICLE_COUNT; i++) {
      const seed = Math.random();
      this.mainSeed[i] = seed;
      this.mainOrder[i] = (i * GOLDEN_RATIO) % 1.0;
      this.mainSize[i] = 0.095 + Math.pow(Math.random(), 2.1) * 0.25;
      this.mainColorMix[i] = seed;
      this.mainIntensity[i] = 0.44 + Math.random() * 0.56;
      this.mainEdge[i] = 0;
      this.mainSpeed[i] = 0;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.mainPos, 3));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(this.mainSize, 1));
    geometry.setAttribute('aSeed', new THREE.BufferAttribute(this.mainSeed, 1));
    geometry.setAttribute('aColorMix', new THREE.BufferAttribute(this.mainColorMix, 1));
    geometry.setAttribute('aIntensity', new THREE.BufferAttribute(this.mainIntensity, 1));
    geometry.setAttribute('aEdge', new THREE.BufferAttribute(this.mainEdge, 1));
    geometry.setAttribute('aSpeed', new THREE.BufferAttribute(this.mainSpeed, 1));

    const material = new THREE.ShaderMaterial({
      vertexShader: MAIN_PARTICLE_VERTEX,
      fragmentShader: MAIN_PARTICLE_FRAGMENT,
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: this.pixelRatio },
        uPrevPrimary: { value: this.prevPrimary },
        uPrevSecondary: { value: this.prevSecondary },
        uPrevAccent: { value: this.prevAccent },
        uColorPrimary: { value: this.currentPrimary },
        uColorSecondary: { value: this.currentSecondary },
        uColorAccent: { value: this.currentAccent },
        uPresenceBlend: { value: 0 },
        uWavePulse: { value: 0 },
        uWaveOriginWorld: { value: this.waveOriginWorld },
        uWaveProgress: { value: 1.0 },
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
    const pos = new Float32Array(BG_PARTICLE_COUNT * 3);
    const seed = new Float32Array(BG_PARTICLE_COUNT);
    const colorMix = new Float32Array(BG_PARTICLE_COUNT);
    const size = new Float32Array(BG_PARTICLE_COUNT);
    const intensity = new Float32Array(BG_PARTICLE_COUNT);

    for (let i = 0; i < BG_PARTICLE_COUNT; i++) {
      const i3 = i * 3;
      pos[i3] = (Math.random() - 0.5) * 28;
      pos[i3 + 1] = (Math.random() - 0.5) * 18;
      pos[i3 + 2] = -5.5 + Math.random() * 7.5;
      const s = Math.random();
      seed[i] = s;
      colorMix[i] = Math.random();
      size[i] = 0.08 + Math.pow(Math.random(), 2.4) * 0.25;
      intensity[i] = 0.18 + 0.34 * s;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geometry.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    geometry.setAttribute('aColorMix', new THREE.BufferAttribute(colorMix, 1));
    geometry.setAttribute('aIntensity', new THREE.BufferAttribute(intensity, 1));

    const material = new THREE.ShaderMaterial({
      vertexShader: BG_PARTICLE_VERTEX,
      fragmentShader: MAIN_PARTICLE_FRAGMENT,
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: this.pixelRatio },
        uPrevPrimary: { value: this.prevPrimary },
        uPrevSecondary: { value: this.prevSecondary },
        uPrevAccent: { value: this.prevAccent },
        uColorPrimary: { value: this.currentPrimary },
        uColorSecondary: { value: this.currentSecondary },
        uColorAccent: { value: this.currentAccent },
        uPresenceBlend: { value: 0 },
        uBodyCenterWorld: { value: this.bodyCenterWorld },
        uWaveOriginWorld: { value: this.waveOriginWorld },
        uWaveProgress: { value: 1.0 },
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

  private createFilamentLayer() {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.filamentPos, 3));
    geometry.setAttribute('aAlpha', new THREE.BufferAttribute(this.filamentAlpha, 1));

    const material = new THREE.ShaderMaterial({
      vertexShader: FILAMENT_VERTEX,
      fragmentShader: FILAMENT_FRAGMENT,
      uniforms: {
        uColor: { value: this.currentAccent },
        uOpacity: { value: 0 },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const lines = new THREE.LineSegments(geometry, material);
    lines.frustumCulled = false;
    return { geometry, material, lines };
  }

  private seedInitialPositions(): void {
    for (let i = 0; i < MAIN_PARTICLE_COUNT; i++) {
      const i3 = i * 3;
      sampleIdleRibbonTarget(
        this.mainOrder[i],
        this.mainSeed[i],
        0,
        this.viewWorldW,
        this.viewWorldH,
        this.idleOut
      );
      this.mainPos[i3] = this.idleOut.x;
      this.mainPos[i3 + 1] = this.idleOut.y;
      this.mainPos[i3 + 2] = this.idleOut.z;
    }
    (this.mainGeom.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  private updateMainParticles(
    dt: number,
    personVisibleNow: boolean,
    pointerIdleActive: boolean
  ): void {
    const snap = this.latestSnapshot;
    const hasFg = personVisibleNow && snap !== null && snap.fgCount > 0;
    const hasEdge = personVisibleNow && snap !== null && snap.edgeCount > 0;

    const edgeCutoff = Math.floor(MAIN_PARTICLE_COUNT * EDGE_RATIO);
    const fillCutoff = Math.floor(MAIN_PARTICLE_COUNT * (EDGE_RATIO + FILL_RATIO));
    const fillCount = Math.max(1, fillCutoff - edgeCutoff);
    const auraCount = Math.max(1, MAIN_PARTICLE_COUNT - fillCutoff);

    const t = this.elapsedSec;
    const damping = Math.exp(-(personVisibleNow ? 6.8 : 3.0) * dt);
    const springStrength = personVisibleNow ? 18.0 : 3.4;
    const sx = this.mapScaleX;
    const sy = this.mapScaleY;

    const ptrX = pointerIdleActive ? (this.pointerU - 0.5) * sx : 0;
    const ptrY = pointerIdleActive ? (0.5 - this.pointerV) * sy : 0;

    let edgeDirty = false;
    let intensityDirty = false;

    for (let i = 0; i < MAIN_PARTICLE_COUNT; i++) {
      const i3 = i * 3;
      const seed = this.mainSeed[i];
      const px = this.mainPos[i3];
      const py = this.mainPos[i3 + 1];
      const pz = this.mainPos[i3 + 2];

      let tx: number;
      let ty: number;
      let tz: number;
      let targetIntensity: number;
      let targetEdge: number;

      if (hasFg && snap) {
        if (hasEdge && i < edgeCutoff) {
          const idx = Math.floor(this.mainOrder[i] * snap.edgeCount) % snap.edgeCount;
          tx = (snap.edgePointsX[idx] - 0.5) * sx;
          ty = (0.5 - snap.edgePointsY[idx]) * sy;
          tz = 0.36 + (seed - 0.5) * 0.42;
          targetIntensity = 1.32 + seed * 0.3;
          targetEdge = 1.0;
        } else if (i < fillCutoff) {
          const fillSlot = i - edgeCutoff;
          const idx = Math.floor(((fillSlot * GOLDEN_RATIO) % 1) * snap.fgCount) % snap.fgCount;
          const u = snap.fgPointsX[idx];
          tx = (u - 0.5) * sx;
          ty = (0.5 - snap.fgPointsY[idx]) * sy;
          const centerOffset = Math.max(0, 1.0 - Math.abs(u - 0.5) * 3.0);
          tz = centerOffset * 0.48 + (seed - 0.5) * 0.68;
          targetIntensity = 0.8 + seed * 0.44;
          targetEdge = 0.0;
        } else {
          const auraSlot = i - fillCutoff;
          const srcX = hasEdge
            ? snap.edgePointsX[Math.floor((auraSlot / auraCount) * snap.edgeCount) % snap.edgeCount]
            : snap.fgPointsX[Math.floor((auraSlot / fillCount) * snap.fgCount) % snap.fgCount];
          const srcY = hasEdge
            ? snap.edgePointsY[Math.floor((auraSlot / auraCount) * snap.edgeCount) % snap.edgeCount]
            : snap.fgPointsY[Math.floor((auraSlot / fillCount) * snap.fgCount) % snap.fgCount];

          const angle = seed * 6.283185 + t * 0.85;
          const haloDist = 0.28 + seed * 0.65;
          tx = (srcX - 0.5) * sx + Math.cos(angle) * haloDist;
          ty = (0.5 - srcY) * sy + Math.sin(angle) * haloDist + 0.16;
          tz = -0.3 + Math.sin(angle * 0.7) * 0.65;
          targetIntensity = 0.52 + seed * 0.44;
          targetEdge = 0.25;
        }
      } else {
        sampleIdleRibbonTarget(
          this.mainOrder[i],
          seed,
          t,
          this.viewWorldW,
          this.viewWorldH,
          this.idleOut
        );
        tx = this.idleOut.x;
        ty = this.idleOut.y;
        tz = this.idleOut.z;

        if (this.mode === 'ACTIVE') {
          ty += 0.55 * Math.sin(t * 0.9 + seed * 10.0);
        }

        targetIntensity = (0.42 + 0.54 * seed) * (1.0 - this.presenceBlend * 0.26);
        targetEdge = 0.0;
      }

      let vx = (this.mainVel[i3] + (tx - px) * springStrength * dt) * damping;
      let vy = (this.mainVel[i3 + 1] + (ty - py) * springStrength * dt) * damping;
      const vz = (this.mainVel[i3 + 2] + (tz - pz) * springStrength * dt) * damping;

      if (pointerIdleActive) {
        const dx = px - ptrX;
        const dy = py - ptrY;
        const d2 = dx * dx + dy * dy;
        if (d2 < 7.5 && d2 > 0.001) {
          const force = (1.0 - d2 / 7.5) * 6.5 * dt;
          const invD = 1.0 / Math.sqrt(d2);
          vx += dx * invD * force;
          vy += dy * invD * force;
        }
      }

      this.mainVel[i3] = vx;
      this.mainVel[i3 + 1] = vy;
      this.mainVel[i3 + 2] = vz;

      this.mainPos[i3] = px + vx * dt;
      this.mainPos[i3 + 1] = py + vy * dt;
      this.mainPos[i3 + 2] = pz + vz * dt;

      const speed = Math.abs(vx) + Math.abs(vy);
      this.mainSpeed[i] += (speed - this.mainSpeed[i]) * 0.16;

      const intDiff = targetIntensity - this.mainIntensity[i];
      if (Math.abs(intDiff) > 0.003) {
        this.mainIntensity[i] += intDiff * (personVisibleNow ? 0.15 : 0.07);
        intensityDirty = true;
      }

      const edgeDiff = targetEdge - this.mainEdge[i];
      if (Math.abs(edgeDiff) > 0.003) {
        this.mainEdge[i] += edgeDiff * 0.14;
        edgeDirty = true;
      }
    }

    (this.mainGeom.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.mainGeom.attributes.aSpeed as THREE.BufferAttribute).needsUpdate = true;
    if (intensityDirty) {
      (this.mainGeom.attributes.aIntensity as THREE.BufferAttribute).needsUpdate = true;
    }
    if (edgeDirty) {
      (this.mainGeom.attributes.aEdge as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  private updateFilaments(personVisibleNow: boolean): void {
    const targetOpacity = personVisibleNow ? 0.2 : 0;
    const current = this.filamentMat.uniforms.uOpacity.value as number;
    const nextOpacity = current + (targetOpacity - current) * 0.12;
    this.filamentMat.uniforms.uOpacity.value = nextOpacity;

    const landmarks = this.latestSnapshot?.landmarks;
    if (!landmarks || nextOpacity < 0.005) {
      this.filamentLines.visible = false;
      return;
    }

    this.filamentLines.visible = true;
    const pulse = 0.78 + 0.22 * Math.sin(this.elapsedSec * 2.2);
    const sx = this.mapScaleX;
    const sy = this.mapScaleY;

    for (let i = 0; i < CONSTELLATION_PAIRS.length; i++) {
      const [aIdx, bIdx] = CONSTELLATION_PAIRS[i];
      const la = landmarks[aIdx];
      const lb = landmarks[bIdx];
      const vIdx = i * 6;
      const aOffset = i * 2;

      if (!la || !lb || la.visibility < 0.42 || lb.visibility < 0.42) {
        this.filamentAlpha[aOffset] = 0;
        this.filamentAlpha[aOffset + 1] = 0;
        continue;
      }

      this.filamentPos[vIdx] = (la.x - 0.5) * sx;
      this.filamentPos[vIdx + 1] = (0.5 - la.y) * sy;
      this.filamentPos[vIdx + 2] = 0.52;

      this.filamentPos[vIdx + 3] = (lb.x - 0.5) * sx;
      this.filamentPos[vIdx + 4] = (0.5 - lb.y) * sy;
      this.filamentPos[vIdx + 5] = 0.52;

      const vis = Math.min(la.visibility, lb.visibility) * pulse;
      this.filamentAlpha[aOffset] = vis;
      this.filamentAlpha[aOffset + 1] = vis;
    }

    (this.filamentGeom.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.filamentGeom.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
  }

  private emitHandTrail(
    hand: { x: number; y: number; vx: number; vy: number; speed: number; active: boolean },
    prev: { x: number; y: number; midX: number; midY: number; active: boolean },
    colorMixBase: number
  ): void {
    if (!hand.active) {
      prev.active = false;
      return;
    }

    const speed = Math.min(hand.speed, 3.0);
    const count = Math.min(18, Math.max(4, Math.floor(4 + speed * 10)));
    const sx = this.mapScaleX;
    const sy = this.mapScaleY;

    // Emit sparks along a C¹-continuous Quadratic Bézier curve between midpoints
    if (!prev.active) {
      prev.x = hand.x;
      prev.y = hand.y;
      prev.midX = hand.x;
      prev.midY = hand.y;
      prev.active = true;
    }

    const p0x = prev.midX;
    const p0y = prev.midY;
    const cx = prev.x;
    const cy = prev.y;
    const p2x = (prev.x + hand.x) * 0.5;
    const p2y = (prev.y + hand.y) * 0.5;

    for (let i = 0; i < count; i++) {
      const t = count > 1 ? i / (count - 1) : 1;
      const omt = 1 - t;
      const u = omt * omt * p0x + 2 * omt * t * cx + t * t * p2x;
      const v = omt * omt * p0y + 2 * omt * t * cy + t * t * p2y;

      const spread = 0.045 + speed * 0.065;
      const angle = Math.random() * 6.283185;
      const radius = Math.random() * spread;

      const idx = this.trailCursor;
      const i3 = idx * 3;
      this.trailCursor = (this.trailCursor + 1) % TRAIL_POOL_COUNT;

      if (this.trailAge[idx] >= 1.0) {
        this.activeTrailCount++;
      }

      this.trailPos[i3] = (u - 0.5) * sx + Math.cos(angle) * radius;
      this.trailPos[i3 + 1] = (0.5 - v) * sy + Math.sin(angle) * radius;
      this.trailPos[i3 + 2] = 0.72 + (Math.random() - 0.5) * 0.24;

      const burstVel = 0.28 + speed * 0.6;
      this.trailVel[i3] = hand.vx * 0.72 + Math.cos(angle) * burstVel * Math.random();
      this.trailVel[i3 + 1] = -hand.vy * 0.72 + Math.sin(angle) * burstVel * Math.random() + 0.3;
      this.trailVel[i3 + 2] = (Math.random() - 0.5) * 0.7;

      this.trailAge[idx] = 0.0;
      this.trailLife[idx] = 0.76 + Math.random() * 0.62;
      this.trailSize[idx] = 0.22 + Math.random() * 0.32;
      this.trailColorMix[idx] = Math.max(
        0,
        Math.min(1, colorMixBase + (Math.random() - 0.5) * 0.22)
      );
      this.trailSeed[idx] = Math.random();
    }

    prev.midX = p2x;
    prev.midY = p2y;
    prev.x = hand.x;
    prev.y = hand.y;
    prev.active = true;
  }

  private emitHarmonicArc(
    left: { x: number; y: number },
    right: { x: number; y: number }
  ): void {
    const sx = this.mapScaleX;
    const sy = this.mapScaleY;
    const ax = (left.x - 0.5) * sx;
    const ay = (0.5 - left.y) * sy;
    const bx = (right.x - 0.5) * sx;
    const by = (0.5 - right.y) * sy;

    const arcCount = 10;
    const t = this.elapsedSec;
    for (let i = 0; i < arcCount; i++) {
      const f = Math.random();
      const arcBend = Math.sin(f * Math.PI);
      const jitter = (Math.sin(t * 28.0 + f * 18.0) + (Math.random() - 0.5) * 1.4) * 0.16 * arcBend;

      const idx = this.trailCursor;
      const i3 = idx * 3;
      this.trailCursor = (this.trailCursor + 1) % TRAIL_POOL_COUNT;

      if (this.trailAge[idx] >= 1.0) {
        this.activeTrailCount++;
      }

      this.trailPos[i3] = ax + (bx - ax) * f + jitter;
      this.trailPos[i3 + 1] = ay + (by - ay) * f + jitter * 0.85;
      this.trailPos[i3 + 2] = 0.85 + arcBend * 0.25;

      this.trailVel[i3] = (Math.random() - 0.5) * 1.4;
      this.trailVel[i3 + 1] = (Math.random() - 0.5) * 1.4 + 0.35;
      this.trailVel[i3 + 2] = (Math.random() - 0.5) * 0.8;

      this.trailAge[idx] = 0.0;
      this.trailLife[idx] = 0.22 + Math.random() * 0.24;
      this.trailSize[idx] = 0.24 + arcBend * 0.24;
      this.trailColorMix[idx] = f;
      this.trailSeed[idx] = Math.random();
    }
  }

  private triggerWaveBurst(u: number, v: number): void {
    const originX = (u - 0.5) * this.mapScaleX;
    const originY = (0.5 - v) * this.mapScaleY;

    const burstCount = 96;
    for (let i = 0; i < burstCount; i++) {
      const idx = this.trailCursor;
      const i3 = idx * 3;
      this.trailCursor = (this.trailCursor + 1) % TRAIL_POOL_COUNT;

      if (this.trailAge[idx] >= 1.0) {
        this.activeTrailCount++;
      }

      const angle = (i / burstCount) * 6.283185 + (Math.random() - 0.5) * 0.22;
      const speed = 1.9 + Math.random() * 5.2;

      this.trailPos[i3] = originX + Math.cos(angle) * 0.1;
      this.trailPos[i3 + 1] = originY + Math.sin(angle) * 0.1;
      this.trailPos[i3 + 2] = 0.86 + (Math.random() - 0.5) * 0.7;

      this.trailVel[i3] = Math.cos(angle) * speed;
      this.trailVel[i3 + 1] = Math.sin(angle) * speed;
      this.trailVel[i3 + 2] = (Math.random() - 0.5) * 1.6;

      this.trailAge[idx] = 0.0;
      this.trailLife[idx] = 0.9 + Math.random() * 0.75;
      this.trailSize[idx] = 0.26 + Math.random() * 0.36;
      this.trailColorMix[idx] = Math.random();
      this.trailSeed[idx] = Math.random();
    }
  }

  private updateTrailParticles(dt: number): void {
    const drag = Math.exp(-2.15 * dt);
    const t = this.elapsedSec;
    let alive = 0;

    for (let i = 0; i < TRAIL_POOL_COUNT; i++) {
      const age = this.trailAge[i];
      if (age >= 1.0) continue;

      const nextAge = age + dt / this.trailLife[i];
      if (nextAge >= 1.0) {
        this.trailAge[i] = 1.0;
        continue;
      }

      alive++;
      this.trailAge[i] = nextAge;
      const i3 = i * 3;
      const seed = this.trailSeed[i];

      let vx = this.trailVel[i3] * drag;
      let vy = this.trailVel[i3 + 1] * drag;
      const vz = this.trailVel[i3 + 2] * drag;

      vx += Math.sin(t * 3.1 + seed * 22.0 + nextAge * 4.5) * 0.7 * dt;
      vy += (0.5 + Math.cos(t * 2.6 + seed * 16.0) * 0.35) * dt;

      this.trailVel[i3] = vx;
      this.trailVel[i3 + 1] = vy;
      this.trailVel[i3 + 2] = vz;

      this.trailPos[i3] += vx * dt;
      this.trailPos[i3 + 1] += vy * dt;
      this.trailPos[i3 + 2] += vz * dt;
    }

    this.activeTrailCount = alive;
    (this.trailGeom.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.trailGeom.attributes.aAge as THREE.BufferAttribute).needsUpdate = true;
    (this.trailGeom.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;
    (this.trailGeom.attributes.aColorMix as THREE.BufferAttribute).needsUpdate = true;
  }
}
