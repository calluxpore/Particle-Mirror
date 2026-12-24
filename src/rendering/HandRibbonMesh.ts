import * as THREE from 'three';

const HISTORY_LENGTH = 44;

/**
 * Continuous tapering 3D triangle-strip light ribbon following a hand trajectory.
 * Zero per-frame allocations — all geometry buffers are pre-allocated.
 */
export class HandRibbonMesh {
  public readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;

  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly spineX = new Float32Array(HISTORY_LENGTH);
  private readonly spineY = new Float32Array(HISTORY_LENGTH);
  private readonly spineZ = new Float32Array(HISTORY_LENGTH);
  private readonly spineWidth = new Float32Array(HISTORY_LENGTH);

  private readonly positions: Float32Array;
  private readonly uvs: Float32Array;

  private initialized = false;
  private headX = 0;
  private headY = 0;
  private headZ = 0.72;
  private opacity = 0;
  private sampleAccum = 0;

  constructor(
    vertexShader: string,
    fragmentShader: string,
    ribbonAColor: THREE.Color,
    ribbonBColor: THREE.Color
  ) {
    const vertexCount = HISTORY_LENGTH * 2;
    this.positions = new Float32Array(vertexCount * 3);
    this.uvs = new Float32Array(vertexCount * 2);

    const indices = new Uint16Array((HISTORY_LENGTH - 1) * 6);
    for (let i = 0; i < HISTORY_LENGTH - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      const idx = i * 6;
      indices[idx] = a;
      indices[idx + 1] = b;
      indices[idx + 2] = c;
      indices[idx + 3] = b;
      indices[idx + 4] = d;
      indices[idx + 5] = c;
    }

    for (let i = 0; i < HISTORY_LENGTH; i++) {
      const u = i / (HISTORY_LENGTH - 1);
      const vIdx = i * 4;
      this.uvs[vIdx] = u;
      this.uvs[vIdx + 1] = -1;
      this.uvs[vIdx + 2] = u;
      this.uvs[vIdx + 3] = 1;
    }

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(this.uvs, 2));
    this.geometry.setIndex(new THREE.BufferAttribute(indices, 1));

    this.material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 0 },
        uRibbonA: { value: ribbonAColor },
        uRibbonB: { value: ribbonBColor },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
  }

  public update(
    worldX: number,
    worldY: number,
    active: boolean,
    speed: number,
    dt: number,
    elapsedSec: number
  ): void {
    this.material.uniforms.uTime.value = elapsedSec;

    if (active) {
      if (!this.initialized) {
        this.initialized = true;
        this.headX = worldX;
        this.headY = worldY;
        this.headZ = 0.72 + Math.sin(elapsedSec * 1.9) * 0.08;
        for (let i = 0; i < HISTORY_LENGTH; i++) {
          this.spineX[i] = this.headX;
          this.spineY[i] = this.headY;
          this.spineZ[i] = this.headZ;
          this.spineWidth[i] = 0.08;
        }
      }

      const smooth = 1 - Math.exp(-18.0 * dt);
      this.headX += (worldX - this.headX) * smooth;
      this.headY += (worldY - this.headY) * smooth;
      this.headZ = 0.72 + Math.sin(elapsedSec * 2.1) * 0.1;

      const targetOpacity = 0.92;
      this.opacity += (targetOpacity - this.opacity) * (1 - Math.exp(-9.0 * dt));
    } else {
      this.opacity *= Math.exp(-3.4 * dt);
      if (this.opacity < 0.008) {
        this.opacity = 0;
        this.initialized = false;
        this.material.uniforms.uOpacity.value = 0;
        this.mesh.visible = false;
        return;
      }
    }

    this.mesh.visible = true;
    this.material.uniforms.uOpacity.value = this.opacity;

    // Shift spine history at a steady visual cadence so the tail always feels silky
    this.sampleAccum += dt;
    if (this.sampleAccum >= 0.012) {
      this.sampleAccum = 0;
      for (let i = HISTORY_LENGTH - 1; i > 0; i--) {
        // Gentle buoyant drift along the trailing wake
        this.spineX[i] = this.spineX[i - 1];
        this.spineY[i] = this.spineY[i - 1] + 0.006;
        this.spineZ[i] = this.spineZ[i - 1] - 0.008;
        this.spineWidth[i] = this.spineWidth[i - 1];
      }
      this.spineX[0] = this.headX;
      this.spineY[0] = this.headY;
      this.spineZ[0] = this.headZ;
      const clampedSpeed = Math.min(speed, 2.8);
      this.spineWidth[0] = 0.09 + clampedSpeed * 0.11;
    } else {
      this.spineX[0] = this.headX;
      this.spineY[0] = this.headY;
      this.spineZ[0] = this.headZ;
    }

    // Build screen-facing triangle strip
    for (let i = 0; i < HISTORY_LENGTH; i++) {
      const prevIdx = Math.max(0, i - 1);
      const nextIdx = Math.min(HISTORY_LENGTH - 1, i + 1);

      let tx = this.spineX[prevIdx] - this.spineX[nextIdx];
      let ty = this.spineY[prevIdx] - this.spineY[nextIdx];
      const len = Math.hypot(tx, ty);
      if (len > 0.0001) {
        tx /= len;
        ty /= len;
      } else {
        tx = 0;
        ty = 1;
      }

      // Perpendicular normal in XY view plane
      const nx = -ty;
      const ny = tx;

      const u = i / (HISTORY_LENGTH - 1);
      // Graceful teardrop taper: slight swell near head, long whisper tail
      const taper = Math.sin(Math.pow(1 - u, 0.72) * Math.PI * 0.5) * (0.18 + 0.82 * (1 - u));
      const halfW = this.spineWidth[i] * taper;

      const cx = this.spineX[i];
      const cy = this.spineY[i];
      const cz = this.spineZ[i];

      const pIdx = i * 6;
      this.positions[pIdx] = cx - nx * halfW;
      this.positions[pIdx + 1] = cy - ny * halfW;
      this.positions[pIdx + 2] = cz;

      this.positions[pIdx + 3] = cx + nx * halfW;
      this.positions[pIdx + 4] = cy + ny * halfW;
      this.positions[pIdx + 5] = cz;
    }

    (this.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
