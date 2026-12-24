import { useCallback, useEffect, useRef, useState } from 'react';
import { AmbientAudioEngine } from './audio/AmbientAudioEngine';
import { CornerControls } from './components/CornerControls';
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
  bloomEnabled: false,
  energyArcActive: false,
  audioPlaying: false,
  audioEnergy: 0,
  wave: {
    leftRaised: false,
    rightRaised: false,
    leftReversals: 0,
    rightReversals: 0,
    cooldownRemainingMs: 0,
  },
  particleCount: 6300,
  cameraStatus: 'Starting...',
};

export function App() {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const debugCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const engineRef = useRef<ParticleMirrorEngine | null>(null);
  const visionRef = useRef<VisionEngine | null>(null);
  const audioRef = useRef<AmbientAudioEngine | null>(null);
  const latestSnapshotRef = useRef<VisionSnapshot | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const debugVisibleRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);
  const cameraStatusRef = useRef<string>('Starting...');

  const [debugVisible, setDebugVisible] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(
    () => Boolean(typeof document !== 'undefined' && document.fullscreenElement)
  );
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [telemetry, setTelemetry] = useState<DebugTelemetry>(INITIAL_TELEMETRY);
  const [toastScene, setToastScene] = useState<ColorScene | null>(null);
  const [toastIndex, setToastIndex] = useState(0);
  const [toastVisible, setToastVisible] = useState(false);
  const [loadingText, setLoadingText] = useState<string | null>(
    'Initializing on-device vision models…'
  );
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraAttempt, setCameraAttempt] = useState(0);

  const showSceneToast = useCallback((scene: ColorScene, index: number) => {
    setToastScene(scene);
    setToastIndex(index);
    setToastVisible(true);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastVisible(false);
      toastTimerRef.current = null;
    }, 2600);
  }, []);

  const triggerNextScene = useCallback(
    (origin?: { x: number; y: number }) => {
      const engine = engineRef.current;
      if (!engine) return;
      const next = engine.nextScene(origin);
      const idx = engine.getStateSnapshot().sceneIndex;
      audioRef.current?.setScene(idx, true);
      showSceneToast(next, idx);
    },
    [showSceneToast]
  );

  const triggerSceneIndex = useCallback(
    (index: number) => {
      const engine = engineRef.current;
      if (!engine) return;
      const next = engine.setSceneIndex(index);
      const idx = engine.getStateSnapshot().sceneIndex;
      audioRef.current?.setScene(idx, true);
      showSceneToast(next, idx);
    },
    [showSceneToast]
  );

  const toggleFullscreen = useCallback(() => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {
        // Fullscreen request can be blocked by browser policy
      });
    } else {
      document.exitFullscreen?.().catch(() => {
        // Ignore exit failures
      });
    }
  }, []);

  const toggleAudio = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    void audio.toggle().then((playing) => {
      setAudioPlaying(playing);
      if (playing && engineRef.current) {
        audio.setScene(engineRef.current.getStateSnapshot().sceneIndex, false);
      }
    });
  }, []);

  // Create and clean up generative ambient audio engine + gentle first-interaction unlock
  useEffect(() => {
    const audio = new AmbientAudioEngine();
    audioRef.current = audio;

    const unlockAudio = (event: Event) => {
      if (audio.isPlaying || audio.hasUserMuted) return;
      // Avoid double-toggling when clicking directly on corner control buttons
      const target = event.target as HTMLElement | null;
      if (target && target.closest('.corner-controls')) return;
      if (event instanceof KeyboardEvent && event.key.toLowerCase() === 'm') return;

      void audio.start().then((started) => {
        if (started) {
          setAudioPlaying(true);
          if (engineRef.current) {
            audio.setScene(engineRef.current.getStateSnapshot().sceneIndex, false);
          }
          window.removeEventListener('pointerdown', unlockAudio);
          window.removeEventListener('keydown', unlockAudio);
        }
      });
    };

    window.addEventListener('pointerdown', unlockAudio, { passive: true });
    window.addEventListener('keydown', unlockAudio);

    return () => {
      window.removeEventListener('pointerdown', unlockAudio);
      window.removeEventListener('keydown', unlockAudio);
      audio.dispose();
      audioRef.current = null;
    };
  }, []);

  // Sync fullscreen icon state with browser fullscreen API (including Esc exit)
  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
    };
  }, []);

  useEffect(() => {
    debugVisibleRef.current = debugVisible;
  }, [debugVisible]);

  // Keyboard shortcuts: D (debug), C (cycle scene), 1-6 (direct scene), B (bloom), M (music), F (fullscreen)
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
      } else if (key === 'b') {
        engineRef.current?.toggleBloom();
      } else if (key === 'm') {
        toggleAudio();
      } else if (key >= '1' && key <= String(COLOR_SCENES.length)) {
        triggerSceneIndex(Number(key) - 1);
      } else if (key === 'f') {
        toggleFullscreen();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [triggerNextScene, triggerSceneIndex, toggleAudio, toggleFullscreen]);

  // Initialize Three.js WebGL stage and unified animation loop
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const engine = new ParticleMirrorEngine(stage);
    engineRef.current = engine;

    const handleResize = () => {
      engine.resize(window.innerWidth, window.innerHeight);
    };
    const handlePointerMove = (e: PointerEvent) => {
      const w = Math.max(1, window.innerWidth);
      const h = Math.max(1, window.innerHeight);
      engine.setPointer(e.clientX / w, e.clientY / h, performance.now());
    };

    window.addEventListener('resize', handleResize);
    window.addEventListener('pointermove', handlePointerMove, { passive: true });

    let rafId = 0;
    let lastFrameTime = performance.now();
    let lastVideoTime = -1;
    let lastAspectW = 0;
    let lastAspectH = 0;

    let renderFrames = 0;
    let renderWindowStart = lastFrameTime;
    let renderFps = 0;
    let avgFrameMs = 16.7;

    let visionFrames = 0;
    let visionWindowStart = lastFrameTime;
    let visionFps = 0;
    let lastVisionMs = 0;
    let lastVisionCallAt = 0;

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

      engine.reportRenderFps(renderFps, dtSec);

      const video = videoRef.current;
      const vision = visionRef.current;

      if (
        video &&
        video.videoWidth > 0 &&
        video.videoHeight > 0 &&
        (video.videoWidth !== lastAspectW || video.videoHeight !== lastAspectH)
      ) {
        lastAspectW = video.videoWidth;
        lastAspectH = video.videoHeight;
        engine.setVideoAspect(lastAspectW, lastAspectH);
      }

      let freshVisionFrame = false;
      if (
        vision &&
        video &&
        video.readyState >= 2 &&
        video.videoWidth > 0 &&
        video.currentTime !== lastVideoTime &&
        now - lastVisionCallAt >= 32
      ) {
        lastVideoTime = video.currentTime;
        lastVisionCallAt = now;
        const snapshot = vision.processVideoFrame(video, now);
        if (snapshot) {
          freshVisionFrame = true;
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

      const audio = audioRef.current;
      if (audio) {
        const preSnap = engine.getStateSnapshot();
        const latest = latestSnapshotRef.current;
        audio.update(dtSec, {
          mode: preSnap.mode,
          presenceBlend: preSnap.presenceBlend,
          leftHand: latest?.leftHand ?? null,
          rightHand: latest?.rightHand ?? null,
          energyArcActive: preSnap.energyArcActive,
        });
        engine.setAudioEnergy(audio.getAudioEnergy());
      }

      engine.render(dtSec, now);

      // Repaint debug preview canvas only when a fresh vision frame arrives
      if (debugVisibleRef.current && debugCanvasRef.current && freshVisionFrame) {
        const engineSnap = engine.getStateSnapshot();
        drawDebugPreview(
          debugCanvasRef.current,
          video,
          latestSnapshotRef.current,
          engineSnap.scene.primary
        );
      }

      // Throttle React telemetry updates to ~10 Hz so React never touches WebGL frame pacing
      if (now - lastTelemetryPush >= 100) {
        lastTelemetryPush = now;
        const engineSnap = engine.getStateSnapshot();
        const snap = latestSnapshotRef.current;
        const waveDebug = vision ? vision.getWaveDebugState(now) : INITIAL_TELEMETRY.wave;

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
          bloomEnabled: engineSnap.bloomEnabled,
          energyArcActive: engineSnap.energyArcActive,
          audioPlaying: audio?.isPlaying ?? false,
          audioEnergy: audio?.getAudioEnergy() ?? 0,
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
      window.removeEventListener('pointermove', handlePointerMove);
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

  const activeScene = COLOR_SCENES[telemetry.sceneIndex] ?? COLOR_SCENES[0];
  const sceneNum = String(toastIndex + 1).padStart(2, '0');
  const totalNum = String(COLOR_SCENES.length).padStart(2, '0');

  return (
    <main className="installation-root">
      <div ref={stageRef} className="webgl-stage" />

      <video
        ref={videoRef}
        className="hidden-video"
        playsInline
        muted
        autoPlay
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          if (v.videoWidth > 0 && v.videoHeight > 0) {
            engineRef.current?.setVideoAspect(v.videoWidth, v.videoHeight);
          }
        }}
      />

      <FpsCounter
        fps={telemetry.renderFps}
        mode={telemetry.mode}
        sceneName={telemetry.sceneName}
        accentColor={activeScene.primary}
        debugVisible={debugVisible}
      />

      {debugVisible && <DebugOverlay ref={debugCanvasRef} telemetry={telemetry} />}

      {!debugVisible && (
        <div
          className={`corner-hint ${telemetry.mode === 'ACTIVE' ? 'corner-hint-dim' : ''}`}
        >
          Wave to transform · D Debug · C / 1–6 Scene · B Bloom · M Music
        </div>
      )}

      <CornerControls
        isFullscreen={isFullscreen}
        audioPlaying={audioPlaying}
        accentColor={activeScene.primary}
        onToggleFullscreen={toggleFullscreen}
        onToggleAudio={toggleAudio}
      />

      <div className={`scene-toast ${toastVisible && toastScene ? 'visible' : ''}`}>
        <span className="toast-kicker">
          {sceneNum} / {totalNum}
        </span>
        <span className="toast-title">{toastScene?.name ?? ''}</span>
        <span
          className="toast-bar"
          style={
            toastScene
              ? {
                  background: `linear-gradient(90deg, transparent, ${toastScene.primary}, ${toastScene.accent}, transparent)`,
                }
              : undefined
          }
        />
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
