import * as THREE from 'three';

const CONTROL_COUNT = 22;
const SUBDIVISIONS = 4;
const SAMPLE_COUNT = (CONTROL_COUNT - 1) * SUBDIVISIONS + 1; // 85 smooth Bézier vertices

const SPRING_STIFFNESS = 260;
const SPRING_DAMPING = 2 * Math.sqrt(SPRING_STIFFNESS); // Critically damped (C¹-continuous)
const KNOT_INTERVAL_SEC = 0.016;

/**
 * Continuous Cubic Bézier / Catmull-Rom splined 3D light ribbon following a hand trajectory.
 * Features a critically-damped spring head, interior Laplacian jitter smoothing,
 * exact analytic Bézier tangents, twist-free normal propagation, and zero GC allocations.
 */
export class HandRibbonMesh {
  public readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;

  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;

  // Coarse control knots smoothed with Laplacian relaxation
  private readonly ctrlX = new Float32Array(CONTROL_COUNT);
  private readonly ctrlY = new Float32Array(CONTROL_COUNT);
  private readonly ctrlZ = new Float32Array(CONTROL_COUNT);
  private readonly ctrlW = new Float32Array(CONTROL_COUNT);

  private readonly positions: Float32Array;
  private readonly uvs: Float32Array;

  private initialized = false;
  private headX = 0;
  private headY = 0;
  private headZ = 0.72;
  private headVx = 0;
  private headVy = 0;
  private headWidth = 0.09;
  private opacity = 0;
  private sampleAccum = 0;

  constructor(
    vertexShader: string,
    fragmentShader: string,
    ribbonAColor: THREE.Color,
    ribbonBColor: THREE.Color
  ) {
    const vertexCount = SAMPLE_COUNT * 2;
    this.positions = new Float32Array(vertexCount * 3);
    this.uvs = new Float32Array(vertexCount * 2);

    const indices = new Uint16Array((SAMPLE_COUNT - 1) * 6);
    for (let i = 0; i < SAMPLE_COUNT - 1; i++) {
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

    for (let i = 0; i < SAMPLE_COUNT; i++) {
      const u = i / (SAMPLE_COUNT - 1);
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
        this.headVx = 0;
        this.headVy = 0;
        this.headWidth = 0.095;
        this.sampleAccum = 0;
        for (let i = 0; i < CONTROL_COUNT; i++) {
          this.ctrlX[i] = this.headX;
          this.ctrlY[i] = this.headY;
          this.ctrlZ[i] = this.headZ;
          this.ctrlW[i] = this.headWidth;
        }
      }

      // Critically-damped 2nd-order spring guarantees C¹-continuous position & velocity
      const ax = (worldX - this.headX) * SPRING_STIFFNESS - this.headVx * SPRING_DAMPING;
      const ay = (worldY - this.headY) * SPRING_STIFFNESS - this.headVy * SPRING_DAMPING;
      this.headVx += ax * dt;
      this.headVy += ay * dt;
      this.headX += this.headVx * dt;
      this.headY += this.headVy * dt;
      this.headZ = 0.72 + Math.sin(elapsedSec * 2.1) * 0.1;

      const clampedSpeed = Math.min(speed, 2.8);
      const targetWidth = 0.095 + clampedSpeed * 0.115;
      this.headWidth += (targetWidth - this.headWidth) * (1 - Math.exp(-10.0 * dt));

      const targetOpacity = 0.94;
      this.opacity += (targetOpacity - this.opacity) * (1 - Math.exp(-9.0 * dt));
    } else {
      this.opacity *= Math.exp(-3.2 * dt);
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

    // Shift control knots at steady cadence with gentle Laplacian smoothing on interior knots
    this.sampleAccum += dt;
    if (this.sampleAccum >= KNOT_INTERVAL_SEC) {
      this.sampleAccum = 0;
      for (let i = CONTROL_COUNT - 1; i > 0; i--) {
        this.ctrlX[i] = this.ctrlX[i - 1];
        this.ctrlY[i] = this.ctrlY[i - 1] + 0.009;
        this.ctrlZ[i] = this.ctrlZ[i - 1] - 0.012;
        this.ctrlW[i] = this.ctrlW[i - 1];
      }

      this.ctrlX[0] = this.headX;
      this.ctrlY[0] = this.headY;
      this.ctrlZ[0] = this.headZ;
      this.ctrlW[0] = this.headWidth;

      // Melt any webcam micro-jitter into pure silky curvature
      for (let i = 1; i < CONTROL_COUNT - 1; i++) {
        this.ctrlX[i] = this.ctrlX[i] * 0.72 + (this.ctrlX[i - 1] + this.ctrlX[i + 1]) * 0.14;
        this.ctrlY[i] = this.ctrlY[i] * 0.72 + (this.ctrlY[i - 1] + this.ctrlY[i + 1]) * 0.14;
        this.ctrlW[i] = this.ctrlW[i] * 0.78 + (this.ctrlW[i - 1] + this.ctrlW[i + 1]) * 0.11;
      }
    } else {
      this.ctrlX[0] = this.headX;
      this.ctrlY[0] = this.headY;
      this.ctrlZ[0] = this.headZ;
      this.ctrlW[0] = this.headWidth;
    }

    // Evaluate Catmull-Rom -> Cubic Bézier spans with exact analytic tangents & twist-free normals
    let sampleIdx = 0;
    let lastTx = 0;
    let lastTy = 1;

    const inv6 = 1 / 6;
    const invSub = 1 / SUBDIVISIONS;

    for (let i = 0; i < CONTROL_COUNT - 1; i++) {
      const i0 = Math.max(0, i - 1);
      const i1 = i;
      const i2 = i + 1;
      const i3 = Math.min(CONTROL_COUNT - 1, i + 2);

      const p0x = this.ctrlX[i0];
      const p0y = this.ctrlY[i0];
      const p0z = this.ctrlZ[i0];

      const b0x = this.ctrlX[i1];
      const b0y = this.ctrlY[i1];
      const b0z = this.ctrlZ[i1];

      const b3x = this.ctrlX[i2];
      const b3y = this.ctrlY[i2];
      const b3z = this.ctrlZ[i2];

      const p3x = this.ctrlX[i3];
      const p3y = this.ctrlY[i3];
      const p3z = this.ctrlZ[i3];

      // Convert Catmull-Rom span to equivalent Cubic Bézier control points
      const b1x = b0x + (b3x - p0x) * inv6;
      const b1y = b0y + (b3y - p0y) * inv6;
      const b1z = b0z + (b3z - p0z) * inv6;

      const b2x = b3x - (p3x - b0x) * inv6;
      const b2y = b3y - (p3y - b0y) * inv6;
      const b2z = b3z - (p3z - b0z) * inv6;

      const w0 = this.ctrlW[i1];
      const w1 = this.ctrlW[i2];

      const subCount = i === CONTROL_COUNT - 2 ? SUBDIVISIONS + 1 : SUBDIVISIONS;
      for (let s = 0; s < subCount; s++) {
        const t = s * invSub;
        const omt = 1 - t;
        const omt2 = omt * omt;
        const t2 = t * t;

        // Exact Cubic Bézier position B(t)
        const c0 = omt2 * omt;
        const c1 = 3 * omt2 * t;
        const c2 = 3 * omt * t2;
        const c3 = t2 * t;

        const cx = c0 * b0x + c1 * b1x + c2 * b2x + c3 * b3x;
        const cy = c0 * b0y + c1 * b1y + c2 * b2y + c3 * b3y;
        const cz = c0 * b0z + c1 * b1z + c2 * b2z + c3 * b3z;

        // Exact analytic Cubic Bézier derivative B'(t)
        const d0 = 3 * omt2;
        const d1 = 6 * omt * t;
        const d2 = 3 * t2;

        let tx = d0 * (b1x - b0x) + d1 * (b2x - b1x) + d2 * (b3x - b2x);
        let ty = d0 * (b1y - b0y) + d1 * (b2y - b1y) + d2 * (b3y - b2y);
        const tLen = Math.hypot(tx, ty);
        if (tLen > 0.0001) {
          tx /= tLen;
          ty /= tLen;
          lastTx = tx;
          lastTy = ty;
        } else {
          tx = lastTx;
          ty = lastTy;
        }

        // Perpendicular screen-plane normal
        const nx = -ty;
        const ny = tx;

        const u = sampleIdx / (SAMPLE_COUNT - 1);
        const smoothW = w0 + (w1 - w0) * t;
        // Graceful calligraphic teardrop taper: soft rounded swell at head, wispy feather tail
        const headSwell = Math.sin(Math.pow(1 - u, 0.68) * Math.PI * 0.5);
        const halfW = smoothW * headSwell * (0.14 + 0.86 * (1 - u));

        const pIdx = sampleIdx * 6;
        this.positions[pIdx] = cx - nx * halfW;
        this.positions[pIdx + 1] = cy - ny * halfW;
        this.positions[pIdx + 2] = cz;

        this.positions[pIdx + 3] = cx + nx * halfW;
        this.positions[pIdx + 4] = cy + ny * halfW;
        this.positions[pIdx + 5] = cz;

        sampleIdx++;
      }
    }

    (this.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
