import type {
  HandPoint,
  PoseLandmark2D,
  WaveDebugState,
  WaveEvent,
} from '../types/installation';

const SMOOTH_ALPHA = 0.45;
const MIN_VISIBILITY = 0.45;
const SHOULDER_MIN_VISIBILITY = 0.35;
const SHOULDER_MARGIN_Y = 0.14;
const FALLBACK_MAX_Y = 0.65;
const MIN_SWING_DX = 0.055;
const MAX_SWING_DY = 0.28;
const WINDOW_MS = 1400;
const REQUIRED_REVERSALS = 3;
const COOLDOWN_MS = 1800;

interface HandTrackerState {
  initialized: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  speed: number;
  lastTimestamp: number;
  raised: boolean;
  anchorX: number;
  anchorY: number;
  direction: -1 | 0 | 1;
  reversals: number[];
}

function createInitialState(): HandTrackerState {
  return {
    initialized: false,
    x: 0.5,
    y: 0.5,
    vx: 0,
    vy: 0,
    speed: 0,
    lastTimestamp: 0,
    raised: false,
    anchorX: 0.5,
    anchorY: 0.5,
    direction: 0,
    reversals: [],
  };
}

function emptyHand(): HandPoint {
  return {
    x: 0.5,
    y: 0.5,
    vx: 0,
    vy: 0,
    speed: 0,
    visibility: 0,
    active: false,
  };
}

function averageHandPoint(
  wrist: PoseLandmark2D,
  index: PoseLandmark2D,
  pinky: PoseLandmark2D
): { x: number; y: number; visibility: number } {
  const wVis = wrist.visibility;
  const iVis = index.visibility;
  const pVis = pinky.visibility;

  // Weight wrist more heavily while pulling toward the palm centroid for smoother trails
  const wWeight = 0.5 * Math.max(0.05, wVis);
  const iWeight = 0.25 * Math.max(0.05, iVis);
  const pWeight = 0.25 * Math.max(0.05, pVis);
  const totalWeight = wWeight + iWeight + pWeight;

  return {
    x: (wrist.x * wWeight + index.x * iWeight + pinky.x * pWeight) / totalWeight,
    y: (wrist.y * wWeight + index.y * iWeight + pinky.y * pWeight) / totalWeight,
    visibility: Math.max(wVis, (iVis + pVis) * 0.5),
  };
}

export class WaveDetector {
  private left = createInitialState();
  private right = createInitialState();
  private lastWaveAt = -COOLDOWN_MS * 2;

  public reset(): void {
    this.left = createInitialState();
    this.right = createInitialState();
  }

  public update(
    landmarks: PoseLandmark2D[] | null,
    timestampMs: number
  ): { leftHand: HandPoint; rightHand: HandPoint; waveEvent: WaveEvent | null } {
    if (!landmarks || landmarks.length < 21) {
      this.decayState(this.left, timestampMs);
      this.decayState(this.right, timestampMs);
      return {
        leftHand: emptyHand(),
        rightHand: emptyHand(),
        waveEvent: null,
      };
    }

    // Landmarks are already mirrored (x = 1 - rawX)
    const leftHandRes = this.updateSingleHand(
      'left',
      this.left,
      landmarks[15],
      landmarks[19],
      landmarks[17],
      landmarks[11],
      timestampMs
    );

    const rightHandRes = this.updateSingleHand(
      'right',
      this.right,
      landmarks[16],
      landmarks[20],
      landmarks[18],
      landmarks[12],
      timestampMs
    );

    let waveEvent: WaveEvent | null = null;
    const cooldownElapsed = timestampMs - this.lastWaveAt >= COOLDOWN_MS;

    if (cooldownElapsed) {
      const triggered = leftHandRes.triggered
        ? { hand: 'left' as const, point: leftHandRes.hand }
        : rightHandRes.triggered
          ? { hand: 'right' as const, point: rightHandRes.hand }
          : null;

      if (triggered) {
        this.lastWaveAt = timestampMs;
        this.left.reversals.length = 0;
        this.left.direction = 0;
        this.right.reversals.length = 0;
        this.right.direction = 0;
        waveEvent = {
          hand: triggered.hand,
          x: triggered.point.x,
          y: triggered.point.y,
          timestamp: timestampMs,
        };
      }
    }

    return {
      leftHand: leftHandRes.hand,
      rightHand: rightHandRes.hand,
      waveEvent,
    };
  }

  public getDebugState(nowMs: number): WaveDebugState {
    this.pruneReversals(this.left, nowMs);
    this.pruneReversals(this.right, nowMs);
    const cooldownRemainingMs = Math.max(
      0,
      Math.round(COOLDOWN_MS - (nowMs - this.lastWaveAt))
    );
    return {
      leftRaised: this.left.raised,
      rightRaised: this.right.raised,
      leftReversals: this.left.reversals.length,
      rightReversals: this.right.reversals.length,
      cooldownRemainingMs,
    };
  }

  private decayState(state: HandTrackerState, nowMs: number): void {
    state.raised = false;
    state.direction = 0;
    state.speed *= 0.8;
    state.vx *= 0.8;
    state.vy *= 0.8;
    state.initialized = false;
    this.pruneReversals(state, nowMs);
  }

  private pruneReversals(state: HandTrackerState, nowMs: number): void {
    while (state.reversals.length > 0 && nowMs - state.reversals[0] > WINDOW_MS) {
      state.reversals.shift();
    }
  }

  private updateSingleHand(
    _side: 'left' | 'right',
    state: HandTrackerState,
    wrist: PoseLandmark2D,
    index: PoseLandmark2D,
    pinky: PoseLandmark2D,
    shoulder: PoseLandmark2D,
    timestampMs: number
  ): { hand: HandPoint; triggered: boolean } {
    const raw = averageHandPoint(wrist, index, pinky);
    const visible = raw.visibility >= MIN_VISIBILITY;

    if (!visible) {
      this.decayState(state, timestampMs);
      return {
        hand: {
          x: state.x,
          y: state.y,
          vx: state.vx,
          vy: state.vy,
          speed: state.speed,
          visibility: raw.visibility,
          active: false,
        },
        triggered: false,
      };
    }

    if (!state.initialized) {
      state.initialized = true;
      state.x = raw.x;
      state.y = raw.y;
      state.vx = 0;
      state.vy = 0;
      state.speed = 0;
      state.lastTimestamp = timestampMs;
      state.anchorX = raw.x;
      state.anchorY = raw.y;
      state.direction = 0;
    } else {
      const dt = Math.max(0.008, Math.min(0.15, (timestampMs - state.lastTimestamp) / 1000));
      const nextX = state.x + (raw.x - state.x) * SMOOTH_ALPHA;
      const nextY = state.y + (raw.y - state.y) * SMOOTH_ALPHA;
      const instVx = (nextX - state.x) / dt;
      const instVy = (nextY - state.y) / dt;

      state.vx = state.vx * 0.55 + instVx * 0.45;
      state.vy = state.vy * 0.55 + instVy * 0.45;
      state.speed = Math.hypot(state.vx, state.vy);
      state.x = nextX;
      state.y = nextY;
      state.lastTimestamp = timestampMs;
    }

    const raisedThresholdY =
      shoulder.visibility >= SHOULDER_MIN_VISIBILITY
        ? shoulder.y + SHOULDER_MARGIN_Y
        : FALLBACK_MAX_Y;
    const isRaised = state.y < raisedThresholdY;
    state.raised = isRaised;

    this.pruneReversals(state, timestampMs);

    let triggered = false;

    if (!isRaised) {
      state.direction = 0;
      state.anchorX = state.x;
      state.anchorY = state.y;
    } else {
      const dx = state.x - state.anchorX;
      const dy = Math.abs(state.y - state.anchorY);

      if (dy > MAX_SWING_DY) {
        // Large vertical motion looks like raising/lowering arm, not waving
        state.direction = 0;
        state.anchorX = state.x;
        state.anchorY = state.y;
        state.reversals.length = 0;
      } else if (Math.abs(dx) >= MIN_SWING_DX) {
        const newDir: -1 | 1 = dx > 0 ? 1 : -1;
        if (state.direction !== 0 && newDir !== state.direction) {
          state.reversals.push(timestampMs);
          if (state.reversals.length >= REQUIRED_REVERSALS) {
            triggered = true;
          }
        }
        state.direction = newDir;
        state.anchorX = state.x;
        state.anchorY = state.y;
      }
    }

    return {
      hand: {
        x: state.x,
        y: state.y,
        vx: state.vx,
        vy: state.vy,
        speed: state.speed,
        visibility: raw.visibility,
        active: true,
      },
      triggered,
    };
  }
}
