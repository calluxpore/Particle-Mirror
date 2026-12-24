import { useCallback, useEffect, useRef, useState } from 'react';
import { DebugOverlay, drawDebugPreview } from './components/DebugOverlay';
import { FpsCounter } from './components/FpsCounter';
import { ParticleMirrorEngine } from './rendering/ParticleMirrorEngine';
import { COLOR_SCENES } from './scenes/colorScenes';
import type { ColorScene, DebugTelemetry, VisionSnapshot } from './types/installation';
import { VisionEngine } from './vision/visionEngine';

const INITIAL_TELEMETRY: DebugTelemetry = {
  renderFps: 0,
  frameMs: 0,
  visionFps: 0,
  visionMs: 0,
  pixelRatio: 1,
  canvasWidth: 0,
  canvasHeight: 0,
  videoWidth: 0,
  videoHeight: 0,
  mode: 'IDLE',
  presenceBlend: 0,
  personDetected: false,
  poseDetected: false,
  segmentationCoverage: 0,
  idleCountdownSec: 0,
  sceneName: COLOR_SCENES[0].name,
  sceneIndex: 0,
  totalScenes: COLOR_SCENES.length,
  delegate: 'LOADING',
  maskInverted: false,
  wave: {
    leftRaised: false,
    rightRaised: false,
    leftReversals: 0,
    rightReversals: 0,
    cooldownRemainingMs: 0,
  },
  particleCount: 11700,
  cameraStatus: 'Starting...',
};

export function App() {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const debugCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const engineRef = useRef<ParticleMirrorEngine | null>(null);
  const visionRef = useRef<VisionEngine | null>(null);
  const latestSnapshotRef = useRef<VisionSnapshot | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const debugVisibleRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);
  const cameraStatusRef = useRef<string>('Starting...');

  const [debugVisible, setDebugVisible] = useState(false);
  const [telemetry, setTelemetry] = useState<DebugTelemetry>(INITIAL_TELEMETRY);
  const [toastScene, setToastScene] = useState<ColorScene | null>(null);
  const [toastVisible, setToastVisible] = useState(false);
  const [loadingText, setLoadingText] = useState<string | null>(
    'Initializing on-device vision models…'
  );
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraAttempt, setCameraAttempt] = useState(0);

  const showSceneToast = useCallback((scene: ColorScene) => {
    setToastScene(scene);
    setToastVisible(true);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastVisible(false);
      toastTimerRef.current = null;
    }, 2200);
  }, []);

  const triggerNextScene = useCallback(
    (origin?: { x: number; y: number }) => {
      const engine = engineRef.current;
      if (!engine) return;
      const next = engine.nextScene(origin);
      showSceneToast(next);
    },
    [showSceneToast]
  );

  // Sync debug visibility ref for the animation loop
  useEffect(() => {
    debugVisibleRef.current = debugVisible;
  }, [debugVisible]);

  // Keyboard shortcuts: D (debug), C (cycle colour scene), F (fullscreen)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
        return;
      }

      const key = event.key.toLowerCase();
      if (key === 'd') {
        setDebugVisible((prev) => !prev);
      } else if (key === 'c') {
        triggerNextScene();
      } else if (key === 'f') {
        if (!document.fullscreenElement) {
          document.documentElement.requestFullscreen?.().catch(() => {
            // Fullscreen request can be blocked by browser policy
          });
        } else {
          document.exitFullscreen?.().catch(() => {
            // Ignore exit failures
          });
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [triggerNextScene]);

  // Initialize Three.js WebGL stage and unified animation loop
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const engine = new ParticleMirrorEngine(stage);
    engineRef.current = engine;

    const handleResize = () => {
      engine.resize(window.innerWidth, window.innerHeight);
    };
    window.addEventListener('resize', handleResize);

    let rafId = 0;
    let lastFrameTime = performance.now();
    let lastVideoTime = -1;

    // FPS tracking windows
    let renderFrames = 0;
    let renderWindowStart = lastFrameTime;
    let renderFps = 0;
    let avgFrameMs = 16.7;

    let visionFrames = 0;
    let visionWindowStart = lastFrameTime;
    let visionFps = 0;
    let lastVisionMs = 0;

    let lastTelemetryPush = 0;

    const loop = (now: number) => {
      rafId = window.requestAnimationFrame(loop);

      const frameMs = Math.max(0.1, now - lastFrameTime);
      const dtSec = frameMs / 1000;
      lastFrameTime = now;

      avgFrameMs = avgFrameMs * 0.9 + frameMs * 0.1;
      renderFrames++;
      if (now - renderWindowStart >= 500) {
        renderFps = Math.round((renderFrames * 1000) / (now - renderWindowStart));
        renderFrames = 0;
        renderWindowStart = now;
      }

      const video = videoRef.current;
      const vision = visionRef.current;

      if (
        vision &&
        video &&
        video.readyState >= 2 &&
        video.videoWidth > 0 &&
        video.currentTime !== lastVideoTime
      ) {
        lastVideoTime = video.currentTime;
        const snapshot = vision.processVideoFrame(video, now);
        if (snapshot) {
          latestSnapshotRef.current = snapshot;
          lastVisionMs = snapshot.inferenceMs;
          visionFrames++;
          engine.updateVision(snapshot, now);

          if (snapshot.waveEvent) {
            triggerNextScene({ x: snapshot.waveEvent.x, y: snapshot.waveEvent.y });
          }
        }
      }

      if (now - visionWindowStart >= 500) {
        visionFps = Math.round((visionFrames * 1000) / (now - visionWindowStart));
        visionFrames = 0;
        visionWindowStart = now;
      }

      engine.render(dtSec, now);

      // Update debug preview canvas directly without triggering 60fps React re-renders
      if (debugVisibleRef.current && debugCanvasRef.current) {
        const engineSnap = engine.getStateSnapshot();
        drawDebugPreview(
          debugCanvasRef.current,
          video,
          latestSnapshotRef.current,
          engineSnap.scene.primary
        );
      }

      // Throttle React telemetry updates to ~10 Hz
      if (now - lastTelemetryPush >= 100) {
        lastTelemetryPush = now;
        const engineSnap = engine.getStateSnapshot();
        const snap = latestSnapshotRef.current;
        const waveDebug = vision
          ? vision.getWaveDebugState(now)
          : INITIAL_TELEMETRY.wave;

        setTelemetry({
          renderFps,
          frameMs: avgFrameMs,
          visionFps,
          visionMs: lastVisionMs,
          pixelRatio: engineSnap.pixelRatio,
          canvasWidth: engineSnap.canvasWidth,
          canvasHeight: engineSnap.canvasHeight,
          videoWidth: video?.videoWidth ?? 0,
          videoHeight: video?.videoHeight ?? 0,
          mode: engineSnap.mode,
          presenceBlend: engineSnap.presenceBlend,
          personDetected: snap?.personDetected ?? false,
          poseDetected: snap?.poseDetected ?? false,
          segmentationCoverage: snap?.segmentationCoverage ?? 0,
          idleCountdownSec: engineSnap.idleCountdownSec,
          sceneName: engineSnap.scene.name,
          sceneIndex: engineSnap.sceneIndex,
          totalScenes: COLOR_SCENES.length,
          delegate: vision ? vision.delegate : 'LOADING',
          maskInverted: snap?.maskInverted ?? false,
          wave: waveDebug,
          particleCount: engineSnap.particleCount,
          cameraStatus: cameraStatusRef.current,
        });
      }
    };

    rafId = window.requestAnimationFrame(loop);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', handleResize);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      engine.dispose();
      engineRef.current = null;
    };
  }, [triggerNextScene]);

  // Initialize MediaPipe VisionEngine once (on-device)
  useEffect(() => {
    let cancelled = false;
    const vision = new VisionEngine();

    setLoadingText('Initializing on-device vision models…');
    vision
      .initialize()
      .then(() => {
        if (cancelled) {
          vision.dispose();
          return;
        }
        visionRef.current = vision;
        setLoadingText(null);
      })
      .catch((err) => {
        vision.dispose();
        if (cancelled) return;
        const message = err instanceof Error ? err.message : 'Failed to load vision models';
        setLoadingText(null);
        setCameraError(`Vision init error: ${message}`);
      });

    return () => {
      cancelled = true;
      if (visionRef.current) {
        visionRef.current.dispose();
        visionRef.current = null;
      }
    };
  }, []);

  // Initialize mirrored 1280x720 webcam input
  useEffect(() => {
    let cancelled = false;

    const stopCurrentStream = () => {
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) {
          track.stop();
        }
        streamRef.current = null;
      }
    };

    const startCamera = async () => {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        cameraStatusRef.current = 'Unavailable';
        setCameraError('Webcam API (getUserMedia) is unavailable in this browser.');
        return;
      }

      cameraStatusRef.current = 'Requesting…';
      setCameraError(null);

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 1280 },
            height: { ideal: 720 },
            facingMode: 'user',
          },
          audio: false,
        });

        if (cancelled) {
          for (const track of stream.getTracks()) {
            track.stop();
          }
          return;
        }

        stopCurrentStream();
        streamRef.current = stream;

        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play();
          if (video.videoWidth > 0 && video.videoHeight > 0) {
            engineRef.current?.setVideoAspect(video.videoWidth, video.videoHeight);
          }
          cameraStatusRef.current = 'Active';
        }
      } catch (err) {
        if (cancelled) return;
        cameraStatusRef.current = 'Unavailable';
        const message =
          err instanceof DOMException && err.name === 'NotAllowedError'
            ? 'Camera permission denied. Allow access to activate the particle mirror.'
            : err instanceof DOMException && err.name === 'NotFoundError'
              ? 'No camera detected. Ambient mode remains active.'
              : 'Could not start webcam stream. Ambient mode remains active.';
        setCameraError(message);
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      stopCurrentStream();
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
    };
  }, [cameraAttempt]);

  return (
    <main className="installation-root">
      <div ref={stageRef} className="webgl-stage" />

      <video
        ref={videoRef}
        className="hidden-video"
        playsInline
        muted
        autoPlay
      />

      <FpsCounter
        fps={telemetry.renderFps}
        mode={telemetry.mode}
        sceneName={telemetry.sceneName}
        debugVisible={debugVisible}
      />

      {debugVisible && <DebugOverlay ref={debugCanvasRef} telemetry={telemetry} />}

      {!debugVisible && (
        <div className="corner-hint">Wave to switch scene · D Debug · F Fullscreen</div>
      )}

      <div className={`scene-toast ${toastVisible && toastScene ? 'visible' : ''}`}>
        <span className="toast-kicker">Colour Scene</span>
        <span className="toast-title">{toastScene?.name ?? ''}</span>
        <span className="toast-sub">{toastScene?.subtitle ?? ''}</span>
      </div>

      {loadingText && !cameraError && (
        <div className="status-banner" role="status">
          <span className="status-spinner" />
          <span>{loadingText}</span>
        </div>
      )}

      {cameraError && (
        <div className="status-banner error" role="alert">
          <span>{cameraError}</span>
          <button
            type="button"
            className="retry-btn"
            onClick={() => setCameraAttempt((n) => n + 1)}
          >
            Retry Camera
          </button>
        </div>
      )}
    </main>
  );
}
