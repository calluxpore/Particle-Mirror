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

1. Go to **Settings → Pages → Build and deployment → Source** and select **GitHub Actions**. Branch-based publishing does not build the Vite application.
2. Push to `main`, or run **Deploy to GitHub Pages** from the Actions tab.

Every push to `main` automatically builds and deploys `dist/` via [.github/workflows/deploy.yml](.github/workflows/deploy.yml).
If deployment fails at **Setup Pages** because the site is not configured, select **GitHub Actions** as the source and rerun the workflow.
