# Particle Mirror

A fullscreen interactive light-sculpture installation built with **Vite + React + TypeScript**, **Three.js WebGL**, **MediaPipe Tasks Vision** (Pose Landmarker + Selfie Segmentation), and a **Web Audio API** generative ambient soundscape. All camera tracking and rendering run **100% on-device**.

**Live Demo (GitHub Pages):** `https://calluxpore.github.io/Particle-Mirror/`

## Controls

- **Wave a raised hand**: Switch colour world with a radial shockwave sweep and musical transition
- **`C`** / **`1–6`**: Cycle or jump directly between the 6 colour worlds (*Bioluminescent Abyss*, *Solar Corona*, *Aether Violet*, *Emerald Sanctuary*, *Sakura Dusk*, *Celestial Silver*)
- **`M`** (or bottom-right speaker icon): Toggle generative ambient music
- **`B`**: Toggle optional extra HDR bloom pass
- **`D`**: Toggle FPS / vision debug telemetry & mirrored mask/skeleton preview
- **`F`** (or bottom-right expand icon): Toggle fullscreen

## Local Development

```bash
npm install
npm run dev
```

Open `http://localhost:5173` and allow webcam access.

## Deploying to GitHub Pages

1. Push this repository to `main` on GitHub.
2. Go to **Settings → Pages → Build and deployment → Source** and select **GitHub Actions**.

Every push to `main` automatically builds and deploys `dist/` via [.github/workflows/deploy.yml](.github/workflows/deploy.yml).
