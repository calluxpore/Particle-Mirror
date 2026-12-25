# Particle Mirror

A fullscreen, interactive light-sculpture installation built with **Vite + React + TypeScript**, **Three.js WebGL**, **MediaPipe Tasks Vision** (Pose Landmarker + Selfie Segmentation), and a **Web Audio API** generative ambient soundscape. Every frame of webcam tracking, rendering, and audio synthesis runs **100% on-device** with no backend.

**Live Demo:** https://calluxpore.github.io/Particle-Mirror/

---

## Features

- **Real-Time Mirrored Silhouette Sculpture**: Transforms your mirrored `1280×720` webcam silhouette into glowing, flowing particles across **5 coordinated WebGL layers**:
  1. **Analytic Aurora Backdrop** — domain-warped wave field reacting to body center, active hands, and radial colour-sweep shockwaves.
  2. **Main Fluid-Sculpture Field (`4,800` particles)** — golden-ratio stratified particles split into `32%` bright contour-edge wisps, `53%` convex-depth volumetric body fill, and `15%` kinetic aura particles (morphing into braided 3D silk streams in `IDLE` mode).
  3. **Depth-of-Field Bokeh Stardust (`600` particles)** — 100% GPU-animated ambient particles that part gently around your silhouette.
  4. **Cubic Bézier Hand Ribbons + Kinetic Sparks (`900` pooled sparks)** — smooth splined 3D plasma ribbons trailing both hands, Quadratic Bézier spark emission, and a **two-hand harmonic energy arc** when palms come close together.
  5. **Gossamer Pose Constellation Filaments** — 12 subtle luminous upper-body threads connecting tracked joints inside the silhouette.
- **Smooth Bézier Light Trails**: Critically-damped 2nd-order spring head tracker (`stiffness = 260`), interior Laplacian knot smoothing (`22` knots → `85` Cubic Bézier vertices), exact analytic tangents, twist-free normal propagation, and a Gaussian optical ribbon shader.
- **Wave Gesture Colour Switching**: Raising either hand and waving side-to-side (3 horizontal reversals within `1.4s`, `1.8s` cooldown) blasts a radial shockwave that sweeps the next colour world and musical key outward from your hand.
- **Automatic 10-Second Idle Return**: Smoothly disperses and returns to the serene braided silk-stream ambient state after `10` seconds with no detected person.
- **Generative Web Audio Music Engine**: Zero-dependency ambient synthesizer with 6 scene-synced musical worlds, a 4-voice breathing drone pad, stereo-panned hand-motion chimes, two-hand harmonic chords, `3.2s` synthesized stereo hall reverb, ping-pong delay, and audio-reactive glow feedback.
- **Performance & Diagnostics**: Always-on top-left FPS pill, capped pixel ratio (`<= 1.5`) with adaptive step-down guard, bottom-right glassmorphic Music & Fullscreen icon controls, and a `D`-key Debug Telemetry overlay with a mirrored `320×180` webcam + segmentation mask + pose skeleton preview.

---

## Tech Stack

| Layer | Technology | Version / Details |
| --- | --- | --- |
| **UI & App Shell** | React + TypeScript | `react@^18.3.1`, `typescript@^5.7.2` (strict mode) |
| **Build Tooling** | Vite | `vite@^6.0.5`, `@vitejs/plugin-react@^4.3.4` (`base: './'`, `outDir: 'docs'`) |
| **3D / WebGL Rendering** | Three.js + Custom GLSL | `three@^0.170.0` (single-pass native optical bloom + lazy `UnrealBloomPass`) |
| **On-Device Computer Vision** | MediaPipe Tasks Vision | `@mediapipe/tasks-vision@1.5.0` (`PoseLandmarker` Lite + `ImageSegmenter` Selfie Segmenter Landscape) |
| **Audio Synthesis** | Web Audio API | Built-in browser API (zero external audio files or keys) |
| **Hosting** | GitHub Pages | Static branch deployment from `main` / `/docs` (no GitHub Actions) |

---

## How It Works

### System Architecture & Real-Time Pipeline

```mermaid
flowchart LR
    CAM["Webcam 1280x720 (Mirrored)"] --> LOOP["Unified rAF Loop (App.tsx)"]

    subgraph VISION["On-Device Vision (Interleaved >= 32ms)"]
        POSE["PoseLandmarker Lite (GPU)"]
        SEG["Selfie Segmenter Landscape (CPU WASM)"]
        WAVE["WaveDetector (Smooth Hands + 3-Sweep Wave)"]
        MASK["Mask Inversion Guard + Stride-3 Edge Sampler"]
        POSE --> WAVE
        SEG --> MASK
    end

    LOOP --> POSE
    LOOP --> SEG

    WAVE --> SNAP["VisionSnapshot"]
    MASK --> SNAP

    subgraph RENDER["ParticleMirrorEngine (Three.js WebGL, DPR <= 1.5)"]
        BG["Aurora Backdrop Plane"]
        MAIN["4,800 Sculpture / Silk Particles"]
        BOKEH["600 GPU Bokeh Particles"]
        RIB["2 Cubic Bezier Hand Ribbons"]
        SPARK["900 Quadratic Bezier Sparks + Arc"]
        FIL["12 Pose Constellation Filaments"]
    end

    subgraph AUDIO["AmbientAudioEngine (Web Audio API)"]
        PAD["4-Voice Breathing Drone Pad"]
        CHIME["Stereo Hand Chimes + Arc Chords"]
        FX["Ping-Pong Delay + 3.2s Hall Reverb"]
        ANA["AnalyserNode Energy (0..1)"]
        PAD --> FX
        CHIME --> FX
        FX --> ANA
    end

    SNAP --> RENDER
    SNAP --> AUDIO
    ANA -->|"Subtle bloom & glow breathing"| RENDER

    RENDER --> SCREEN["Fullscreen Canvas + Bottom-Right Controls"]
    LOOP -->|"Throttled 10 Hz"| HUD["FPS Pill + Debug Overlay (D)"]
```

### Presence & Interaction State Machine

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE: Ambient silk streams, cursor ripple, soft meditative drone pad
    ACTIVE: Glowing particle silhouette, Bezier hand ribbons, hand chimes, open filter

    IDLE --> ACTIVE: Person detected (Pose or Mask coverage > 2.5%)
    ACTIVE --> ACTIVE: Wave gesture (3 reversals in 1.4s) -> Radial colour-sweep + key change
    ACTIVE --> COUNTDOWN: No person detected
    COUNTDOWN: Particles loosen softly during 10s timer
    COUNTDOWN --> ACTIVE: Person re-enters frame
    COUNTDOWN --> IDLE: 10.0s elapsed with no person
```

### Frame-by-Frame Flow

1. **Capture**: `getUserMedia` streams `1280×720` user-facing video into a hidden `<video>` element; all coordinates are mirrored horizontally (`x = 1 - rawX`) to feel like a true mirror.
2. **Interleaved Vision**: To avoid blocking a single frame with both models, `VisionEngine` alternates calls (`>= 32ms` apart):
   - Even calls run `PoseLandmarker` on the **GPU** delegate (33 skeletal landmarks, no pixel readback).
   - Odd calls run `ImageSegmenter` on the **CPU** WASM SIMD delegate (eliminating blocking `gl.readPixels()` stalls), copying mask data out immediately and calling `.close()` to prevent WASM/GPU memory leaks.
3. **Mask & Gesture Processing**: A torso-vs-corner inversion guard automatically protects against inverted segmentation masks. Foreground and contour edge points are extracted into pre-allocated typed arrays, while `WaveDetector` smooths hand positions/velocities and detects raised-hand wave sweeps.
4. **WebGL Rendering**: `ParticleMirrorEngine` maps normalized webcam coordinates using cover aspect-ratio scaling so silhouettes never stretch. Particles spring smoothly between braided idle silk streams and the live silhouette, while `HandRibbonMesh` evaluates Cubic Bézier ribbons with exact analytic derivatives.
5. **Generative Audio**: `AmbientAudioEngine` glides its drone pad to the active scene's chord, opens the low-pass filter with visitor presence, plays stereo-panned chimes from hand velocity and height, and feeds smoothed `0..1` audio energy back into subtle visual bloom breathing.

---

## Colour & Musical Worlds

Every visual palette pairs 1:1 with a dedicated musical world:

| Key | World Name | Aesthetic | Drone & Scale |
| --- | --- | --- | --- |
| `1` | **Bioluminescent Abyss** | Midnight teal, electric cyan, glacial seafoam, violet aura | D2 — D Dorian crystal chimes |
| `2` | **Solar Corona** | Obsidian dark, molten gold, vermilion ember, rose corona | F2 — F Lydian warm swells |
| `3` | **Aether Violet** | Cosmic indigo, luminous orchid, electric iris, cerulean | C♯2 — C♯ Minor 9 glassy plucks |
| `4` | **Emerald Sanctuary** | Abyssal jade, viridian light, aquamarine mist, sunlit gold | G2 — G Major Pentatonic |
| `5` | **Sakura Dusk** | Twilight plum, blossom pink, peach-amber, pale lavender | A2 — A Hirajoshi pentatonic |
| `6` | **Celestial Silver** | Gallery black, liquid mercury, cool starlight, champagne gold | E2 — E Lydian glass harmonica |

---

## Performance Optimizations

- **Single-Pass Native Optical Bloom by Default**: Renders straight via `renderer.render(scene, camera)` using widened Gaussian additive halos on particles, sparks, and ribbons — avoiding ~12 offscreen post-processing passes every frame. Extra quarter-res `UnrealBloomPass` HDR bloom is allocated **lazily** only when pressing `B`.
- **Capped Pixel Ratio + Adaptive Guard**: Caps `devicePixelRatio` at `1.5` and gently steps down (`1.5 → 1.15 → 1.0`) if sustained FPS stays below `50` for over `2s`.
- **Zero `gl.readPixels()` Stall**: Runs the compact `selfie_segmenter_landscape` model on WASM SIMD CPU while keeping `PoseLandmarker` on GPU, interleaved across frames.
- **No `backdrop-filter` Stalls**: Replaces per-frame framebuffer blur copies over the WebGL canvas with crisp translucent dark gallery glass.
- **Minimal Per-Frame GPU Uploads**: GPU-only animation for the `600` bokeh particles and `aColorMix` colour drift, dirty-checked `aIntensity`/`aEdge` uploads, `activeTrailCount` fast-path skip for idle sparks, and pre-allocated typed arrays across vision and rendering.
- **Throttled React Telemetry**: Debug preview canvas repaints only on fresh vision frames; React state updates are throttled to `~10 Hz`.

---

## Controls

| Input | Action |
| --- | --- |
| **Wave raised hand** | Switch to next colour world with radial shockwave & musical transition |
| **`C`** | Cycle to the next colour world |
| **`1`–`6`** | Jump directly to a specific colour world |
| **`M`** / Speaker icon | Toggle generative ambient music |
| **`B`** | Toggle optional extra quarter-res HDR bloom pass |
| **`D`** | Toggle debug telemetry panel & mirrored mask/skeleton preview |
| **`F`** / Expand icon | Toggle fullscreen |
| **Mouse move (idle)** | Gentle tactile ripple across the ambient silk streams |

---

## Project Structure

```text
Particle-Mirror/
├── index.html                        # Entry HTML, inline SVG favicon, dark theme-color
├── package.json                      # Dependencies & scripts (pinned @mediapipe/tasks-vision 1.5.0)
├── tsconfig.json                     # Strict TypeScript config
├── vite.config.ts                    # Relative base ('./'), outDir: 'docs', vendor chunking
├── public/
│   └── .nojekyll                     # Disables Jekyll processing on GitHub Pages
├── docs/                             # Built static site served by GitHub Pages (main /docs)
└── src/
    ├── main.tsx                      # React root mount
    ├── App.tsx                       # Unified rAF loop, webcam/vision lifecycle, shortcuts, UI
    ├── index.css                     # Fullscreen layout & gallery glass HUD styling
    ├── types/
    │   └── installation.ts           # Shared TypeScript interfaces
    ├── scenes/
    │   └── colorScenes.ts            # 6 curated colour world definitions
    ├── vision/
    │   ├── visionEngine.ts           # MediaPipe Pose + Selfie Segmenter (interleaved GPU+CPU)
    │   └── waveDetector.ts           # Smoothed hand tracking & wave gesture detection
    ├── rendering/
    │   ├── ParticleMirrorEngine.ts   # Three.js WebGL engine & 5-layer particle orchestrator
    │   ├── HandRibbonMesh.ts         # Cubic Bézier / Catmull-Rom splined 3D hand ribbons
    │   ├── particleShaders.ts        # Custom GLSL vertex & fragment shaders
    │   └── flowField.ts              # Lightweight idle silk-stream mapping
    ├── audio/
    │   └── AmbientAudioEngine.ts     # Web Audio API generative ambient synthesizer
    └── components/
        ├── FpsCounter.tsx            # Top-left FPS, mode, & active scene pill
        ├── DebugOverlay.tsx          # Mirrored mask/skeleton PiP & live telemetry panel
        └── CornerControls.tsx        # Bottom-right Music & Fullscreen icon dock
```

---

## Local Development

```bash
npm install
npm run dev
```

Open `http://localhost:5173` and allow webcam access.

| Script | Description |
| --- | --- |
| `npm run dev` | Start Vite dev server on `http://localhost:5173` |
| `npm run typecheck` | Run strict TypeScript check (`tsc --noEmit`) |
| `npm run build` | Typecheck and build static site into `docs/` |
| `npm run preview` | Preview the production `docs/` build locally |

---

## Customization

- **Colour Palettes**: Edit `COLOR_SCENES` in [`src/scenes/colorScenes.ts`](src/scenes/colorScenes.ts) (`background`, `nebulaA`, `nebulaB`, `primary`, `secondary`, `accent`, `trailA`, `trailB`, `ribbonA`, `ribbonB`, `bloomStrength`).
- **Musical Scales & Drones**: Edit the matching 1:1 entries in `MUSICAL_WORLDS` inside [`src/audio/AmbientAudioEngine.ts`](src/audio/AmbientAudioEngine.ts).
- **Wave Gesture Sensitivity**: Adjust `SHOULDER_MARGIN_Y`, `MIN_SWING_DX`, `REQUIRED_REVERSALS`, `WINDOW_MS`, or `COOLDOWN_MS` in [`src/vision/waveDetector.ts`](src/vision/waveDetector.ts).
- **Particle Budgets & Idle Timer**: Adjust `MAIN_PARTICLE_COUNT`, `BG_PARTICLE_COUNT`, `TRAIL_POOL_COUNT`, `MAX_PIXEL_RATIO`, or `IDLE_TIMEOUT_MS` at the top of [`src/rendering/ParticleMirrorEngine.ts`](src/rendering/ParticleMirrorEngine.ts).

---

## Deploying to GitHub Pages (No GitHub Actions)

1. Build the static bundle into `docs/` and push to `main`:
   ```bash
   npm run build
   git add -A
   git commit -m "Build static site to docs/"
   git push origin main
   ```
2. On GitHub, go to **Settings → Pages → Build and deployment → Source** and choose **Deploy from a branch** → Branch: **`main`**, Folder: **`/docs`** → **Save**.

Every time you update the app, run `npm run build` and push `docs/` to update the live site.

---

## Privacy

All webcam processing (`getUserMedia`), pose estimation, selfie segmentation, particle rendering, and audio synthesis happen locally inside your browser. No video frames, landmarks, or telemetry ever leave your device.
