export const BACKDROP_VERTEX = /* glsl */ `
  varying vec2 vUv;

  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const BACKDROP_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform vec2 uResolution;
  uniform vec3 uBgColor;
  uniform vec3 uNebulaA;
  uniform vec3 uNebulaB;
  uniform vec3 uPrevNebulaA;
  uniform vec3 uPrevNebulaB;
  uniform vec3 uPrimaryColor;
  uniform vec3 uAccentColor;
  uniform vec2 uBodyCenter;
  uniform vec2 uLeftHand;
  uniform vec2 uRightHand;
  uniform float uLeftHandActive;
  uniform float uRightHandActive;
  uniform float uPresenceBlend;
  uniform vec2 uWaveOrigin;
  uniform float uWaveProgress;

  varying vec2 vUv;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  void main() {
    float aspect = uResolution.x / max(1.0, uResolution.y);
    vec2 p = (vUv - 0.5) * vec2(aspect, 1.0) * 2.4;
    float t = uTime * 0.18;

    // Fast analytic domain-warped aurora wave field (~15x faster than multi-octave FBM)
    vec2 w = p;
    w.x += sin(p.y * 1.4 + t * 0.9) * 0.55 + cos(p.x * 0.8 - t * 0.6) * 0.35;
    w.y += cos(p.x * 1.25 - t * 0.75) * 0.5 + sin(p.y * 0.9 + t * 0.55) * 0.3;

    float bandA = 0.5 + 0.5 * sin(w.x * 1.2 + w.y * 0.95 + t * 0.7);
    float bandB = 0.5 + 0.5 * cos(w.x * 0.95 - w.y * 1.35 - t * 0.55);
    float bandC = 0.5 + 0.5 * sin(length(w) * 1.45 - t * 0.45);

    float auroraA = smoothstep(0.22, 0.92, bandA * 0.65 + bandC * 0.35);
    float auroraB = smoothstep(0.28, 0.94, bandB * 0.7 + bandA * 0.3);

    // Radial colour-sweep blend triggered by wave gesture
    float waveDist = length((vUv - uWaveOrigin) * vec2(aspect, 1.0));
    float sweepRadius = uWaveProgress * 2.2;
    float sweepMask = smoothstep(sweepRadius + 0.18, sweepRadius - 0.18, waveDist);
    float isSweeping = step(0.001, uWaveProgress) * step(uWaveProgress, 0.999);
    float palMix = mix(1.0, sweepMask, isSweeping);

    vec3 nebA = mix(uPrevNebulaA, uNebulaA, palMix);
    vec3 nebB = mix(uPrevNebulaB, uNebulaB, palMix);

    vec3 col = uBgColor;
    col += nebA * auroraA * 0.68;
    col += nebB * auroraB * 0.6;

    // Volumetric body aura behind the silhouette
    vec2 bodyUv = (vUv - uBodyCenter) * vec2(aspect, 1.0);
    float bodyGlow = exp(-dot(bodyUv, bodyUv) * 4.2) * uPresenceBlend;
    col += mix(uPrimaryColor, nebA, 0.35) * bodyGlow * 0.22;

    // Subtle hand light pools on the atmosphere
    vec2 lhUv = (vUv - uLeftHand) * vec2(aspect, 1.0);
    vec2 rhUv = (vUv - uRightHand) * vec2(aspect, 1.0);
    float lhGlow = exp(-dot(lhUv, lhUv) * 20.0) * uLeftHandActive * uPresenceBlend;
    float rhGlow = exp(-dot(rhUv, rhUv) * 20.0) * uRightHandActive * uPresenceBlend;
    col += uPrimaryColor * lhGlow * 0.22;
    col += uAccentColor * rhGlow * 0.22;

    // Expanding luminous shockwave ring when switching scenes
    if (isSweeping > 0.5) {
      float ringWidth = 0.045 + uWaveProgress * 0.08;
      float ring = exp(-pow((waveDist - sweepRadius) / ringWidth, 2.0));
      float fade = (1.0 - uWaveProgress) * (1.0 - uWaveProgress);
      col += mix(uPrimaryColor, vec3(1.0), 0.35) * ring * fade * 0.85;
    }

    // Museum gallery vignette
    vec2 vigUv = vUv - 0.5;
    float vignette = 1.0 - dot(vigUv, vigUv) * 1.15;
    col *= clamp(vignette, 0.24, 1.0);

    // Anti-banding micro-dither
    col += (hash(gl_FragCoord.xy + fract(uTime)) - 0.5) / 255.0;

    gl_FragColor = vec4(col, 1.0);
  }
`;

export const MAIN_PARTICLE_VERTEX = /* glsl */ `
  attribute float aSize;
  attribute float aSeed;
  attribute float aColorMix;
  attribute float aIntensity;
  attribute float aEdge;
  attribute float aSpeed;

  uniform float uTime;
  uniform float uPixelRatio;
  uniform float uPresenceBlend;
  uniform float uWavePulse;
  uniform vec2 uWaveOriginWorld;
  uniform float uWaveProgress;

  varying float vColorMix;
  varying float vIntensity;
  varying float vEdge;
  varying float vTwinkle;
  varying float vSweepMix;
  varying float vSpeedGlow;

  void main() {
    vEdge = aEdge;

    // GPU-side micro-turbulence (free organic shimmer with zero CPU flow-field cost)
    float ph = aSeed * 43.1 + uTime * 1.35;
    float shimmerAmp = mix(0.09, 0.045 + aEdge * 0.03, uPresenceBlend);
    vec3 displaced = position + vec3(
      sin(ph + position.y * 0.85),
      cos(ph * 0.92 + position.x * 0.85),
      sin(ph * 0.7 + position.x * 0.45)
    ) * shimmerAmp;

    // Animate colour-mix on GPU so aColorMix stays static (zero per-frame upload)
    vColorMix = clamp(aColorMix + 0.14 * sin(displaced.y * 0.45 + uTime * 0.45), 0.0, 1.0);

    float twinkle = 0.78 + 0.22 * sin(uTime * (1.7 + aSeed * 2.5) + aSeed * 37.3);
    vTwinkle = twinkle;

    // Velocity-responsive incandescent luminance
    float speedGlow = clamp(aSpeed * 0.22, 0.0, 0.85);
    vSpeedGlow = speedGlow;

    // Radial colour-wave sweep across the sculpture
    float waveDist = length(displaced.xy - uWaveOriginWorld);
    float sweepRadius = uWaveProgress * 24.0;
    float sweepBand = exp(-pow((waveDist - sweepRadius) / 1.9, 2.0)) * uWavePulse;

    float isSweeping = step(0.001, uWaveProgress) * step(uWaveProgress, 0.999);
    float insideWave = smoothstep(sweepRadius + 1.2, sweepRadius - 1.2, waveDist);
    vSweepMix = mix(1.0, insideWave, isSweeping);

    vIntensity = aIntensity + sweepBand * 0.95 + speedGlow * 0.55;

    vec4 mvPosition = modelViewMatrix * vec4(displaced, 1.0);
    float depth = max(1.6, -mvPosition.z);

    float sizeScale =
      mix(1.02, 1.22, uPresenceBlend) +
      sweepBand * 0.45 +
      aEdge * 0.16 +
      speedGlow * 0.2;

    float pointSize = aSize * sizeScale * (162.0 / depth) * uPixelRatio;
    gl_PointSize = clamp(pointSize, 1.5, 28.0 * uPixelRatio);

    gl_Position = projectionMatrix * mvPosition;
  }
`;

export const BG_PARTICLE_VERTEX = /* glsl */ `
  attribute float aSize;
  attribute float aSeed;
  attribute float aColorMix;
  attribute float aIntensity;

  uniform float uTime;
  uniform float uPixelRatio;
  uniform float uPresenceBlend;
  uniform vec2 uBodyCenterWorld;
  uniform float uWaveProgress;
  uniform vec2 uWaveOriginWorld;

  varying float vColorMix;
  varying float vIntensity;
  varying float vEdge;
  varying float vTwinkle;
  varying float vSweepMix;
  varying float vSpeedGlow;

  void main() {
    vColorMix = aColorMix;
    vEdge = 0.0;
    vSpeedGlow = 0.0;

    // 100% GPU-animated depth bokeh drift
    vec3 pos = position;
    pos.x += sin(uTime * 0.17 + aSeed * 19.0) * 0.85;
    pos.y += cos(uTime * 0.14 + aSeed * 15.0) * 0.7;

    // Gently part bokeh away from the visitor silhouette
    vec2 toBody = pos.xy - uBodyCenterWorld;
    float d2 = dot(toBody, toBody);
    if (d2 < 14.0 && d2 > 0.001) {
      float push = (1.0 - d2 / 14.0) * 1.1 * uPresenceBlend;
      pos.xy += normalize(toBody) * push;
    }

    float twinkle = 0.76 + 0.24 * sin(uTime * (0.9 + aSeed * 1.4) + aSeed * 31.0);
    vTwinkle = twinkle;
    vIntensity = aIntensity * (1.0 - uPresenceBlend * 0.35);

    float waveDist = length(pos.xy - uWaveOriginWorld);
    float sweepRadius = uWaveProgress * 24.0;
    float isSweeping = step(0.001, uWaveProgress) * step(uWaveProgress, 0.999);
    vSweepMix = mix(1.0, smoothstep(sweepRadius + 1.2, sweepRadius - 1.2, waveDist), isSweeping);

    vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
    float depth = max(1.8, -mvPosition.z);
    gl_PointSize = clamp(aSize * (145.0 / depth) * uPixelRatio, 1.2, 22.0 * uPixelRatio);
    gl_Position = projectionMatrix * mvPosition;
  }
`;

export const MAIN_PARTICLE_FRAGMENT = /* glsl */ `
  uniform vec3 uPrevPrimary;
  uniform vec3 uPrevSecondary;
  uniform vec3 uPrevAccent;
  uniform vec3 uColorPrimary;
  uniform vec3 uColorSecondary;
  uniform vec3 uColorAccent;

  varying float vColorMix;
  varying float vIntensity;
  varying float vEdge;
  varying float vTwinkle;
  varying float vSweepMix;
  varying float vSpeedGlow;

  vec3 samplePalette(vec3 c1, vec3 c2, vec3 c3, float t) {
    if (t < 0.52) {
      return mix(c1, c2, t / 0.52);
    }
    return mix(c2, c3, (t - 0.52) / 0.48);
  }

  void main() {
    vec2 uv = gl_PointCoord - vec2(0.5);
    float d2 = dot(uv, uv);
    if (d2 > 0.25) discard;

    // Single-pass native optical bloom: crisp incandescent core + wide silky halo
    float core = exp(-d2 * 38.0);
    float halo = exp(-d2 * 5.6) * 0.48;
    float glow = core + halo;

    vec3 prevCol = samplePalette(uPrevPrimary, uPrevSecondary, uPrevAccent, vColorMix);
    vec3 nextCol = samplePalette(uColorPrimary, uColorSecondary, uColorAccent, vColorMix);
    vec3 col = mix(prevCol, nextCol, vSweepMix);

    float hotCore = core * (0.3 + vEdge * 0.44 + vSpeedGlow * 0.34);
    col = mix(col, vec3(1.0, 0.99, 1.0), clamp(hotCore, 0.0, 0.9));

    float alpha = glow * vTwinkle * clamp(vIntensity, 0.0, 1.75) * 0.74;
    gl_FragColor = vec4(col * (0.98 + core * 0.72), alpha);
  }
`;

export const TRAIL_PARTICLE_VERTEX = /* glsl */ `
  attribute float aAge;
  attribute float aSize;
  attribute float aColorMix;
  attribute float aSeed;

  uniform float uPixelRatio;
  uniform float uTime;

  varying float vLife;
  varying float vColorMix;
  varying float vSeed;

  void main() {
    float life = clamp(1.0 - aAge, 0.0, 1.0);
    vLife = life;
    vColorMix = aColorMix;
    vSeed = aSeed;

    if (life <= 0.001) {
      gl_PointSize = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    float depth = max(1.6, -mvPosition.z);

    float taper = pow(life, 0.5);
    float sparkle = 0.84 + 0.16 * sin(uTime * 13.0 + aSeed * 41.0);
    gl_PointSize = clamp(
      aSize * taper * sparkle * (170.0 / depth) * uPixelRatio,
      0.0,
      30.0 * uPixelRatio
    );

    gl_Position = projectionMatrix * mvPosition;
  }
`;

export const TRAIL_PARTICLE_FRAGMENT = /* glsl */ `
  uniform vec3 uTrailA;
  uniform vec3 uTrailB;

  varying float vLife;
  varying float vColorMix;
  varying float vSeed;

  void main() {
    if (vLife <= 0.001) discard;

    vec2 uv = gl_PointCoord - vec2(0.5);
    float d2 = dot(uv, uv);
    if (d2 > 0.25) discard;

    float core = exp(-d2 * 40.0);
    float halo = exp(-d2 * 6.5) * 0.55;

    float mixT = clamp(vColorMix + (1.0 - vLife) * 0.36 + 0.06 * sin(vSeed * 23.0), 0.0, 1.0);
    vec3 col = mix(uTrailA, uTrailB, mixT);
    col = mix(col, vec3(1.0), core * (0.55 * vLife + 0.2));

    float alpha = (core + halo) * vLife * vLife * 0.94;
    gl_FragColor = vec4(col * 1.28, alpha);
  }
`;

export const RIBBON_VERTEX = /* glsl */ `
  varying vec2 vUv;

  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const RIBBON_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform float uOpacity;
  uniform vec3 uRibbonA;
  uniform vec3 uRibbonB;

  varying vec2 vUv;

  void main() {
    float age = vUv.x;
    float across = vUv.y;

    // C∞-smooth Gaussian light profile (no sharp centerline crease)
    float c2 = across * across;
    float core = exp(-c2 * 14.0);
    float sheath = exp(-c2 * 2.6) * 0.68;

    float shimmer = 0.82 + 0.18 * sin(age * 16.0 - uTime * 8.0 + across * 1.6);

    vec3 col = mix(uRibbonA, uRibbonB, smoothstep(0.0, 0.95, age + c2 * 0.2));
    col = mix(col, vec3(1.0), core * 0.62 * (1.0 - age * 0.6));

    float headFade = smoothstep(0.0, 0.035, age);
    float tailFade = pow(max(0.0, 1.0 - age), 1.55);
    float alpha = (core + sheath) * headFade * tailFade * shimmer * uOpacity * 0.8;

    if (alpha <= 0.002) discard;
    gl_FragColor = vec4(col * 1.38, alpha);
  }
`;

export const FILAMENT_VERTEX = /* glsl */ `
  attribute float aAlpha;
  varying float vAlpha;

  void main() {
    vAlpha = aAlpha;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const FILAMENT_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying float vAlpha;

  void main() {
    float alpha = vAlpha * uOpacity;
    if (alpha <= 0.002) discard;
    gl_FragColor = vec4(uColor, alpha);
  }
`;

export const FINISHING_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uShockwave: { value: 0.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uShockwave;
    varying vec2 vUv;

    void main() {
      vec2 centered = vUv - 0.5;
      float dist = length(centered);

      // Subtle chromatic aberration impulse during wave transitions
      float caAmount = uShockwave * dist * 0.011;
      vec2 dir = dist > 0.0001 ? centered / dist : vec2(0.0);

      float r = texture2D(tDiffuse, vUv + dir * caAmount).r;
      float g = texture2D(tDiffuse, vUv).g;
      float b = texture2D(tDiffuse, vUv - dir * caAmount).b;

      gl_FragColor = vec4(max(vec3(r, g, b), 0.0), 1.0);
    }
  `,
};
