export type InstallationMode = 'IDLE' | 'ACTIVE';

export interface ColorScene {
  id: string;
  name: string;
  subtitle: string;
  background: string;
  nebulaA: string;
  nebulaB: string;
  primary: string;
  secondary: string;
  accent: string;
  trailA: string;
  trailB: string;
  ribbonA: string;
  ribbonB: string;
  bloomStrength: number;
}

export interface HandPoint {
  x: number;
  y: number;
  vx: number;
  vy: number;
  speed: number;
  visibility: number;
  active: boolean;
}

export interface WaveEvent {
  hand: 'left' | 'right';
  x: number;
  y: number;
  timestamp: number;
}

export interface PoseLandmark2D {
  x: number;
  y: number;
  z: number;
  visibility: number;
}

export interface VisionSnapshot {
  timestamp: number;
  personDetected: boolean;
  poseDetected: boolean;
  segmentationCoverage: number;
  landmarks: PoseLandmark2D[] | null;
  leftHand: HandPoint;
  rightHand: HandPoint;
  waveEvent: WaveEvent | null;
  fgPointsX: Float32Array;
  fgPointsY: Float32Array;
  fgCount: number;
  edgePointsX: Float32Array;
  edgePointsY: Float32Array;
  edgeCount: number;
  maskData: Float32Array | null;
  maskWidth: number;
  maskHeight: number;
  maskInverted: boolean;
  maskVersion: number;
  inferenceMs: number;
}

export interface WaveDebugState {
  leftRaised: boolean;
  rightRaised: boolean;
  leftReversals: number;
  rightReversals: number;
  cooldownRemainingMs: number;
}

export interface DebugTelemetry {
  renderFps: number;
  frameMs: number;
  visionFps: number;
  visionMs: number;
  pixelRatio: number;
  canvasWidth: number;
  canvasHeight: number;
  videoWidth: number;
  videoHeight: number;
  mode: InstallationMode;
  presenceBlend: number;
  personDetected: boolean;
  poseDetected: boolean;
  segmentationCoverage: number;
  idleCountdownSec: number;
  sceneName: string;
  sceneIndex: number;
  totalScenes: number;
  delegate: string;
  maskInverted: boolean;
  bloomEnabled: boolean;
  energyArcActive: boolean;
  audioPlaying: boolean;
  audioEnergy: number;
  wave: WaveDebugState;
  particleCount: number;
  cameraStatus: string;
}
