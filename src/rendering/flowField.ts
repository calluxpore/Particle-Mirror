export interface Vec3Out {
  x: number;
  y: number;
  z: number;
}

/**
 * Lightweight mapping of idle particles into sweeping, intertwined silk streams
 * drifting gracefully across the gallery viewport in 3D depth.
 */
export function sampleIdleRibbonTarget(
  indexNorm: number,
  seed: number,
  t: number,
  worldW: number,
  worldH: number,
  out: Vec3Out
): void {
  const halfW = worldW * 0.62;
  const halfH = worldH * 0.52;
  const streamId = Math.floor(seed * 4.0);

  if (streamId < 3) {
    const phase = streamId * 2.0943951;
    const u = ((indexNorm + t * (0.018 + streamId * 0.004)) % 1.0) * 2.0 - 1.0;
    const xBase = u * halfW * 1.12;
    const s1 = Math.sin(u * 2.6 + t * 0.34 + phase);
    const c1 = Math.cos(u * 2.4 + t * 0.29 + phase);
    const spread = Math.sin(seed * 91.7) * 0.65;

    out.x = xBase;
    out.y = s1 * halfH * 0.4 + spread + (streamId - 1) * 0.85;
    out.z = c1 * 1.85 + (seed - 0.5) * 1.4 - 0.4;
  } else {
    const angle = indexNorm * 43.982297 + t * 0.045;
    const radius = Math.sqrt((indexNorm * 0.85 + seed * 0.15) % 1.0);
    out.x = Math.cos(angle) * halfW * 1.08 * radius;
    out.y = Math.sin(angle) * halfH * 0.92 * radius;
    out.z = -1.6 + Math.sin(angle + t * 0.22) * 1.2 + (seed - 0.5) * 1.2;
  }
}
