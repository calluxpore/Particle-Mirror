import {
  FilesetResolver,
  ImageSegmenter,
  PoseLandmarker,
} from '@mediapipe/tasks-vision';
import type { PoseLandmark2D, VisionSnapshot, WaveDebugState } from '../types/installation';
import { WaveDetector } from './waveDetector';

const WASM_CDN_URL =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm';
const POSE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task';
const SEGMENTER_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter_landscape/float16/latest/selfie_segmenter_landscape.tflite';

const MAX_FG_POINTS = 16384;
const MAX_EDGE_POINTS = 8192;
const FG_THRESHOLD = 0.52;
const EDGE_NEIGHBOR_THRESHOLD = 0.45;
const MIN_SEG_COVERAGE = 0.025;
const INVERSION_STREAK_TRIGGER = 5;

export class VisionEngine {
  private poseLandmarker: PoseLandmarker | null = null;
  private imageSegmenter: ImageSegmenter | null = null;
  private readonly waveDetector = new WaveDetector();

  private delegateLabel = 'INIT';
  private fgMaskIndex: number | null = null;
  private invertMask = false;
  private invertStreak = 0;
  private lastTimestamp = 0;
  private frameParity = 0;
  private maskVersion = 0;

  // Cached results for interleaved inference (Pose on even calls, Segmenter on odd calls)
  private cachedLandmarks: PoseLandmark2D[] | null = null;
  private cachedPoseDetected = false;
  private cachedCorePoseVisible = false;
  private cachedFgCount = 0;
  private cachedEdgeCount = 0;
  private cachedSegCoverage = 0;
  private cachedLeftHand: VisionSnapshot['leftHand'] = {
    x: 0.5,
    y: 0.5,
    vx: 0,
    vy: 0,
    speed: 0,
    visibility: 0,
    active: false,
  };
  private cachedRightHand: VisionSnapshot['rightHand'] = {
    x: 0.5,
    y: 0.5,
    vx: 0,
    vy: 0,
    speed: 0,
    visibility: 0,
    active: false,
  };

  // Pre-allocated typed arrays to keep per-frame GC pressure near zero
  private readonly fgPointsX = new Float32Array(MAX_FG_POINTS);
  private readonly fgPointsY = new Float32Array(MAX_FG_POINTS);
  private readonly edgePointsX = new Float32Array(MAX_EDGE_POINTS);
  private readonly edgePointsY = new Float32Array(MAX_EDGE_POINTS);
  private maskBuffer: Float32Array | null = null;
  private maskWidth = 0;
  private maskHeight = 0;

  public get delegate(): string {
    return this.delegateLabel;
  }

  public getWaveDebugState(nowMs: number): WaveDebugState {
    return this.waveDetector.getDebugState(nowMs);
  }

  public async initialize(): Promise<void> {
    const vision = await FilesetResolver.forVisionTasks(WASM_CDN_URL);

    // Run ImageSegmenter on CPU (WASM SIMD) to avoid blocking gl.readPixels() GPU stalls.
    // Run PoseLandmarker on GPU (outputs only 33 floats, no pixel readback), with CPU fallback.
    try {
      const [pose, segmenter] = await this.createModels(vision, 'GPU', 'CPU');
      this.poseLandmarker = pose;
      this.imageSegmenter = segmenter;
      this.delegateLabel = 'GPU+CPU';
    } catch {
      this.disposeModels();
      const [pose, segmenter] = await this.createModels(vision, 'CPU', 'CPU');
      this.poseLandmarker = pose;
      this.imageSegmenter = segmenter;
      this.delegateLabel = 'CPU';
    }

    this.resolveInitialMaskIndex();
  }

  public processVideoFrame(video: HTMLVideoElement, nowMs: number): VisionSnapshot | null {
    if (!this.poseLandmarker || !this.imageSegmenter) return null;
    if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
      return null;
    }

    const startMs = performance.now();
    // MediaPipe VIDEO mode requires strictly monotonically increasing integer timestamps
    const ts = Math.max(Math.round(nowMs), this.lastTimestamp + 1);
    this.lastTimestamp = ts;

    // Interleave PoseLandmarker and ImageSegmenter across frames to cut per-frame blocking in half
    const runPose = (this.frameParity & 1) === 0;
    this.frameParity++;

    let waveEvent: VisionSnapshot['waveEvent'] = null;

    if (runPose) {
      let mirroredLandmarks: PoseLandmark2D[] | null = null;
      let poseDetected = false;
      let corePoseVisible = false;

      const poseResult = this.poseLandmarker.detectForVideo(video, ts);
      try {
        const firstPose = poseResult.landmarks?.[0];
        if (firstPose && firstPose.length > 0) {
          poseDetected = true;
          mirroredLandmarks = new Array(firstPose.length);
          for (let i = 0; i < firstPose.length; i++) {
            const lm = firstPose[i];
            mirroredLandmarks[i] = {
              x: 1 - lm.x,
              y: lm.y,
              z: lm.z,
              visibility: lm.visibility ?? 0.85,
            };
          }

          const noseVis = mirroredLandmarks[0]?.visibility ?? 0;
          const lShoulderVis = mirroredLandmarks[11]?.visibility ?? 0;
          const rShoulderVis = mirroredLandmarks[12]?.visibility ?? 0;
          corePoseVisible =
            noseVis >= 0.45 || lShoulderVis >= 0.45 || rShoulderVis >= 0.45;
        }
      } finally {
        poseResult.close();
      }

      this.cachedLandmarks = mirroredLandmarks;
      this.cachedPoseDetected = poseDetected;
      this.cachedCorePoseVisible = corePoseVisible;

      const waveUpdate = this.waveDetector.update(mirroredLandmarks, nowMs);
      this.cachedLeftHand = waveUpdate.leftHand;
      this.cachedRightHand = waveUpdate.rightHand;
      waveEvent = waveUpdate.waveEvent;
    } else {
      const segResult = this.imageSegmenter.segmentForVideo(video, ts);
      try {
        const masks = segResult.confidenceMasks;
        if (masks && masks.length > 0) {
          const chosenIdx = this.pickConfidenceMaskIndex(masks.length);
          const mask = masks[chosenIdx];
          const mw = mask.width;
          const mh = mask.height;
          const rawFloat = mask.getAsFloat32Array();
          const totalPixels = mw * mh;

          if (!this.maskBuffer || this.maskBuffer.length !== totalPixels) {
            this.maskBuffer = new Float32Array(totalPixels);
          }
          // Copy out immediately so segResult.close() can release GPU/WASM memory right away
          this.maskBuffer.set(rawFloat.subarray(0, totalPixels));
          this.maskWidth = mw;
          this.maskHeight = mh;
          this.maskVersion++;

          this.updateMaskInversionGuard(this.cachedLandmarks, this.maskBuffer, mw, mh);

          const extracted = this.extractSilhouettePoints(
            this.maskBuffer,
            mw,
            mh,
            this.invertMask
          );
          this.cachedFgCount = extracted.fgCount;
          this.cachedEdgeCount = extracted.edgeCount;
          this.cachedSegCoverage = extracted.coverage;
        }
      } finally {
        segResult.close();
      }
    }

    const personDetected =
      (this.cachedPoseDetected && this.cachedCorePoseVisible) ||
      this.cachedSegCoverage > MIN_SEG_COVERAGE;
    const inferenceMs = performance.now() - startMs;

    return {
      timestamp: nowMs,
      personDetected,
      poseDetected: this.cachedPoseDetected,
      segmentationCoverage: this.cachedSegCoverage,
      landmarks: this.cachedLandmarks,
      leftHand: this.cachedLeftHand,
      rightHand: this.cachedRightHand,
      waveEvent,
      fgPointsX: this.fgPointsX,
      fgPointsY: this.fgPointsY,
      fgCount: this.cachedFgCount,
      edgePointsX: this.edgePointsX,
      edgePointsY: this.edgePointsY,
      edgeCount: this.cachedEdgeCount,
      maskData: this.maskBuffer,
      maskWidth: this.maskWidth,
      maskHeight: this.maskHeight,
      maskInverted: this.invertMask,
      maskVersion: this.maskVersion,
      inferenceMs,
    };
  }

  public dispose(): void {
    this.disposeModels();
    this.maskBuffer = null;
    this.maskWidth = 0;
    this.maskHeight = 0;
    this.waveDetector.reset();
  }

  private async createModels(
    vision: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>,
    poseDelegate: 'GPU' | 'CPU',
    segDelegate: 'GPU' | 'CPU'
  ): Promise<[PoseLandmarker, ImageSegmenter]> {
    return Promise.all([
      PoseLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: POSE_MODEL_URL,
          delegate: poseDelegate,
        },
        runningMode: 'VIDEO',
        numPoses: 1,
        minPoseDetectionConfidence: 0.5,
        minPosePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
        outputSegmentationMasks: false,
      }),
      ImageSegmenter.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: SEGMENTER_MODEL_URL,
          delegate: segDelegate,
        },
        runningMode: 'VIDEO',
        outputCategoryMask: false,
        outputConfidenceMasks: true,
      }),
    ]);
  }

  private resolveInitialMaskIndex(): void {
    if (!this.imageSegmenter) return;
    try {
      const labels = this.imageSegmenter.getLabels();
      if (Array.isArray(labels) && labels.length > 0) {
        const personIdx = labels.findIndex((label) => {
          const lower = label.toLowerCase();
          return lower.includes('selfie') || lower.includes('person');
        });
        if (personIdx >= 0) {
          this.fgMaskIndex = personIdx;
          return;
        }
      }
    } catch {
      // Ignore if labels metadata is unavailable
    }
    this.fgMaskIndex = null;
  }

  private pickConfidenceMaskIndex(maskCount: number): number {
    if (maskCount <= 1) return 0;
    if (this.fgMaskIndex !== null && this.fgMaskIndex < maskCount) {
      return this.fgMaskIndex;
    }
    // Standard binary selfie segmenter convention: 0 = background, 1 = foreground/person
    return 1;
  }

  private updateMaskInversionGuard(
    mirroredLandmarks: PoseLandmark2D[] | null,
    mask: Float32Array,
    mw: number,
    mh: number
  ): void {
    if (!mirroredLandmarks || mirroredLandmarks.length < 25) {
      this.invertStreak = 0;
      return;
    }

    const ls = mirroredLandmarks[11];
    const rs = mirroredLandmarks[12];
    const lh = mirroredLandmarks[23];
    const rh = mirroredLandmarks[24];
    if (
      ls.visibility < 0.5 ||
      rs.visibility < 0.5 ||
      lh.visibility < 0.45 ||
      rh.visibility < 0.45
    ) {
      this.invertStreak = 0;
      return;
    }

    // Convert mirrored torso midpoint back to unmirrored mask coords
    const torsoMirroredX = (ls.x + rs.x + lh.x + rh.x) * 0.25;
    const torsoY = (ls.y + rs.y + lh.y + rh.y) * 0.25;
    const mx = Math.max(0, Math.min(mw - 1, Math.round((1 - torsoMirroredX) * (mw - 1))));
    const my = Math.max(0, Math.min(mh - 1, Math.round(torsoY * (mh - 1))));

    const rawTorso = mask[my * mw + mx];
    const rawCornerAvg =
      (mask[2 * mw + 2] +
        mask[2 * mw + (mw - 3)] +
        mask[(mh - 3) * mw + 2] +
        mask[(mh - 3) * mw + (mw - 3)]) *
      0.25;

    const torsoConf = this.invertMask ? 1 - rawTorso : rawTorso;
    const cornerConf = this.invertMask ? 1 - rawCornerAvg : rawCornerAvg;

    if (torsoConf < 0.25 && cornerConf > 0.75) {
      this.invertStreak += 1;
      if (this.invertStreak >= INVERSION_STREAK_TRIGGER) {
        this.invertMask = !this.invertMask;
        this.invertStreak = 0;
      }
    } else {
      this.invertStreak = 0;
    }
  }

  private extractSilhouettePoints(
    mask: Float32Array,
    mw: number,
    mh: number,
    invert: boolean
  ): { fgCount: number; edgeCount: number; coverage: number } {
    const stride = 3;
    const neighborOffset = 3;
    const invW = 1 / mw;
    const invH = 1 / mh;

    let fgCount = 0;
    let edgeCount = 0;
    let scanned = 0;
    let fgTotal = 0;

    for (let y = 0; y < mh; y += stride) {
      const rowOffset = y * mw;
      const yUp = Math.max(0, y - neighborOffset) * mw;
      const yDown = Math.min(mh - 1, y + neighborOffset) * mw;

      for (let x = 0; x < mw; x += stride) {
        scanned++;
        const raw = mask[rowOffset + x];
        const conf = invert ? 1 - raw : raw;
        if (conf <= FG_THRESHOLD) continue;

        fgTotal++;
        // Mirror horizontally so world coordinates match the mirrored webcam view
        const u = 1 - (x + 0.5) * invW;
        const v = (y + 0.5) * invH;

        if (fgCount < MAX_FG_POINTS) {
          this.fgPointsX[fgCount] = u;
          this.fgPointsY[fgCount] = v;
          fgCount++;
        }

        const xLeft = Math.max(0, x - neighborOffset);
        const xRight = Math.min(mw - 1, x + neighborOffset);

        const cL = invert ? 1 - mask[rowOffset + xLeft] : mask[rowOffset + xLeft];
        const cR = invert ? 1 - mask[rowOffset + xRight] : mask[rowOffset + xRight];
        const cU = invert ? 1 - mask[yUp + x] : mask[yUp + x];
        const cD = invert ? 1 - mask[yDown + x] : mask[yDown + x];

        if (
          cL < EDGE_NEIGHBOR_THRESHOLD ||
          cR < EDGE_NEIGHBOR_THRESHOLD ||
          cU < EDGE_NEIGHBOR_THRESHOLD ||
          cD < EDGE_NEIGHBOR_THRESHOLD
        ) {
          if (edgeCount < MAX_EDGE_POINTS) {
            this.edgePointsX[edgeCount] = u;
            this.edgePointsY[edgeCount] = v;
            edgeCount++;
          }
        }
      }
    }

    return {
      fgCount,
      edgeCount,
      coverage: scanned > 0 ? fgTotal / scanned : 0,
    };
  }

  private disposeModels(): void {
    if (this.poseLandmarker) {
      try {
        this.poseLandmarker.close();
      } catch {
        // Ignore teardown errors
      }
      this.poseLandmarker = null;
    }
    if (this.imageSegmenter) {
      try {
        this.imageSegmenter.close();
      } catch {
        // Ignore teardown errors
      }
      this.imageSegmenter = null;
    }
  }
}
