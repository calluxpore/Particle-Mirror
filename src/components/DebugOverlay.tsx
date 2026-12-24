import { forwardRef } from 'react';
import type { DebugTelemetry, VisionSnapshot } from '../types/installation';

// Pose Landmarker major skeletal connections for the mirrored debug overlay
const POSE_CONNECTIONS: ReadonlyArray<[number, number]> = [
  [11, 12],
  [11, 13],
  [13, 15],
  [12, 14],
  [14, 16],
  [11, 23],
  [12, 24],
  [23, 24],
  [23, 25],
  [25, 27],
  [24, 26],
  [26, 28],
  [15, 19],
  [15, 17],
  [16, 20],
  [16, 18],
];

const PIP_W = 320;
const PIP_H = 180;

// Reusable offscreen buffer for rendering the selfie segmentation mask
let maskCanvas: HTMLCanvasElement | null = null;
let maskCtx: CanvasRenderingContext2D | null = null;
let maskImageData: ImageData | null = null;

export function drawDebugPreview(
  canvas: HTMLCanvasElement,
  video: HTMLVideoElement | null,
  snapshot: VisionSnapshot | null,
  accentHex: string
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, PIP_W, PIP_H);
  ctx.fillStyle = '#070a14';
  ctx.fillRect(0, 0, PIP_W, PIP_H);

  // 1. Draw mirrored webcam feed
  if (video && video.readyState >= 2 && video.videoWidth > 0) {
    ctx.save();
    ctx.translate(PIP_W, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0, PIP_W, PIP_H);
    ctx.restore();
  } else {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('No webcam stream', PIP_W / 2, PIP_H / 2 + 4);
    ctx.textAlign = 'left';
  }

  if (!snapshot) return;

  // 2. Overlay mirrored segmentation mask
  if (snapshot.maskData && snapshot.maskWidth > 0 && snapshot.maskHeight > 0) {
    const mw = snapshot.maskWidth;
    const mh = snapshot.maskHeight;

    if (!maskCanvas || maskCanvas.width !== mw || maskCanvas.height !== mh) {
      maskCanvas = document.createElement('canvas');
      maskCanvas.width = mw;
      maskCanvas.height = mh;
      maskCtx = maskCanvas.getContext('2d');
      maskImageData = maskCtx ? maskCtx.createImageData(mw, mh) : null;
    }

    if (maskCtx && maskImageData) {
      const pixels = maskImageData.data;
      const mask = snapshot.maskData;
      const invert = snapshot.maskInverted;

      for (let y = 0; y < mh; y++) {
        for (let x = 0; x < mw; x++) {
          const srcIdx = y * mw + x;
          // Mirror horizontally to align with mirrored video
          const dstX = mw - 1 - x;
          const dstIdx = (y * mw + dstX) * 4;
          const rawConf = mask[srcIdx];
          const conf = invert ? 1 - rawConf : rawConf;
          if (conf > 0.48) {
            pixels[dstIdx] = 0;
            pixels[dstIdx + 1] = 230;
            pixels[dstIdx + 2] = 255;
            pixels[dstIdx + 3] = Math.round((conf - 0.35) * 145);
          } else {
            pixels[dstIdx + 3] = 0;
          }
        }
      }

      maskCtx.putImageData(maskImageData, 0, 0);
      ctx.drawImage(maskCanvas, 0, 0, PIP_W, PIP_H);
    }
  }

  // 3. Draw mirrored Pose landmarks & skeleton
  const landmarks = snapshot.landmarks;
  if (landmarks && landmarks.length >= 29) {
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (const [a, b] of POSE_CONNECTIONS) {
      const la = landmarks[a];
      const lb = landmarks[b];
      if (!la || !lb || la.visibility < 0.35 || lb.visibility < 0.35) continue;
      ctx.moveTo(la.x * PIP_W, la.y * PIP_H);
      ctx.lineTo(lb.x * PIP_W, lb.y * PIP_H);
    }
    ctx.stroke();

    for (let i = 0; i < landmarks.length; i++) {
      const lm = landmarks[i];
      if (lm.visibility < 0.35) continue;
      ctx.fillStyle = i <= 10 ? 'rgba(255,255,255,0.45)' : accentHex;
      ctx.beginPath();
      ctx.arc(lm.x * PIP_W, lm.y * PIP_H, i === 15 || i === 16 ? 3.5 : 2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 4. Highlight active tracked hands + velocity vectors
  const drawHand = (
    hand: VisionSnapshot['leftHand'],
    color: string,
    label: string
  ) => {
    if (!hand.active) return;
    const hx = hand.x * PIP_W;
    const hy = hand.y * PIP_H;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(hx, hy, 8, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(hx, hy);
    ctx.lineTo(hx + hand.vx * 26, hy + hand.vy * 26);
    ctx.stroke();

    ctx.fillStyle = color;
    ctx.font = 'bold 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(label, hx + 10, hy + 4);
  };

  drawHand(snapshot.leftHand, '#7ef9ff', 'L');
  drawHand(snapshot.rightHand, '#f472b6', 'R');
}

interface DebugOverlayProps {
  telemetry: DebugTelemetry;
}

export const DebugOverlay = forwardRef<HTMLCanvasElement, DebugOverlayProps>(
  function DebugOverlay({ telemetry }, canvasRef) {
    return (
      <aside className="debug-panel" aria-label="Debug telemetry overlay">
        <div className="debug-header">
          <span>DEBUG TELEMETRY</span>
          <span className="debug-chip">{telemetry.delegate}</span>
        </div>

        <canvas
          ref={canvasRef}
          width={PIP_W}
          height={PIP_H}
          className="debug-pip"
        />

        <div className="debug-grid">
          <div className="debug-row">
            <span className="debug-key">Render</span>
            <span className="debug-val">
              {telemetry.renderFps} FPS ({telemetry.frameMs.toFixed(1)} ms)
            </span>
          </div>
          <div className="debug-row">
            <span className="debug-key">Vision</span>
            <span className="debug-val">
              {telemetry.visionFps} FPS ({telemetry.visionMs.toFixed(1)} ms)
            </span>
          </div>
          <div className="debug-row">
            <span className="debug-key">Pixel Ratio</span>
            <span className="debug-val">{telemetry.pixelRatio.toFixed(2)} (cap 1.50)</span>
          </div>
          <div className="debug-row">
            <span className="debug-key">Canvas</span>
            <span className="debug-val">
              {telemetry.canvasWidth}×{telemetry.canvasHeight}
            </span>
          </div>
          <div className="debug-row">
            <span className="debug-key">Camera</span>
            <span className="debug-val">
              {telemetry.videoWidth > 0
                ? `${telemetry.videoWidth}×${telemetry.videoHeight} (mirrored)`
                : telemetry.cameraStatus}
            </span>
          </div>
          <div className="debug-row">
            <span className="debug-key">Mode</span>
            <span className="debug-val">
              {telemetry.mode} ({(telemetry.presenceBlend * 100).toFixed(0)}%)
            </span>
          </div>
          <div className="debug-row">
            <span className="debug-key">Person / Pose</span>
            <span className="debug-val">
              {telemetry.personDetected ? 'YES' : 'NO'} / {telemetry.poseDetected ? 'YES' : 'NO'}
            </span>
          </div>
          <div className="debug-row">
            <span className="debug-key">Mask Coverage</span>
            <span className="debug-val">
              {(telemetry.segmentationCoverage * 100).toFixed(1)}%
              {telemetry.maskInverted ? ' (inv)' : ''}
            </span>
          </div>
          <div className="debug-row">
            <span className="debug-key">Idle Return</span>
            <span className="debug-val">
              {telemetry.mode === 'ACTIVE'
                ? `${telemetry.idleCountdownSec.toFixed(1)} s`
                : 'IDLE'}
            </span>
          </div>
          <div className="debug-row">
            <span className="debug-key">Scene</span>
            <span className="debug-val">
              {telemetry.sceneIndex + 1}/{telemetry.totalScenes} — {telemetry.sceneName}
            </span>
          </div>
          <div className="debug-row">
            <span className="debug-key">Wave L / R</span>
            <span className="debug-val">
              {telemetry.wave.leftRaised ? 'UP' : '--'}:{telemetry.wave.leftReversals} /{' '}
              {telemetry.wave.rightRaised ? 'UP' : '--'}:{telemetry.wave.rightReversals}
              {telemetry.wave.cooldownRemainingMs > 0
                ? ` (${(telemetry.wave.cooldownRemainingMs / 1000).toFixed(1)}s)`
                : ''}
            </span>
          </div>
          <div className="debug-row">
            <span className="debug-key">Bloom</span>
            <span className="debug-val">{telemetry.bloomEnabled ? 'ON' : 'OFF'}</span>
          </div>
          <div className="debug-row">
            <span className="debug-key">Hand Resonance</span>
            <span className="debug-val">{telemetry.energyArcActive ? 'ARC' : '--'}</span>
          </div>
          <div className="debug-row">
            <span className="debug-key">Audio</span>
            <span className="debug-val">
              {telemetry.audioPlaying
                ? `ON (${Math.round(telemetry.audioEnergy * 100)}%)`
                : 'MUTED'}
            </span>
          </div>
          <div className="debug-row">
            <span className="debug-key">Particles</span>
            <span className="debug-val">{telemetry.particleCount.toLocaleString()}</span>
          </div>
        </div>

        <div className="debug-footer">
          <span><kbd>D</kbd> Debug</span>
          <span><kbd>C</kbd>/<kbd>1–6</kbd> Scene</span>
          <span><kbd>B</kbd> Bloom</span>
          <span><kbd>M</kbd> Music</span>
          <span><kbd>F</kbd> Full</span>
        </div>
      </aside>
    );
  }
);
