export const MAIN_PARTICLE_VERTEX = /* glsl */ `
  attribute float aSize;
  attribute float aSeed;
  attribute float aColorMix;
  attribute float aIntensity;
  attribute float aEdge;

  uniform float uTime;
  uniform float uPixelRatio;
  uniform float uPresenceBlend;
  uniform float uWavePulse;

  varying float vColorMix;
  varying float vIntensity;
  varying float vEdge;
  varying float vTwinkle;

  void main() {
    vColorMix = aColorMix;
    vEdge = aEdge;

    float twinkle = 0.78 + 0.22 * sin(uTime * (1.8 + aSeed * 2.4) + aSeed * 41.3);
    vTwinkle = twinkle;

    // Gentle wave ripple boost across the particle field when switching scenes
    float dist = length(position.xy);
    float ripple = sin(dist * 1.1 - (1.0 - uWavePulse) * 14.0) * 0.5 + 0.5;
    float pulseBoost = uWavePulse * ripple * 0.65;

    vIntensity = aIntensity + pulseBoost;

    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    float depth = max(1.5, -mvPosition.z);

    float sizeScale = mix(1.0, 1.18, uPresenceBlend) + pulseBoost * 0.35 + aEdge * 0.16;
    float pointSize = aSize * sizeScale * (145.0 / depth) * uPixelRatio;
    gl_PointSize = clamp(pointSize, 1.5, 42.0 * uPixelRatio);

    gl_Position = projectionMatrix * mvPosition;
  }
`;

export const MAIN_PARTICLE_FRAGMENT = /* glsl */ `
  uniform vec3 uColorPrimary;
  uniform vec3 uColorSecondary;
  uniform vec3 uColorAccent;

  varying float vColorMix;
  varying float vIntensity;
  varying float vEdge;
  varying float vTwinkle;

  void main() {
    vec2 uv = gl_PointCoord - vec2(0.5);
    float d2 = dot(uv, uv);
    if (d2 > 0.25) discard;

    // Dual-gaussian radial glow: crisp luminous core + wide soft halo
    float core = exp(-d2 * 36.0);
    float halo = exp(-d2 * 10.0) * 0.55;
    float glow = core + halo;

    // Blend across primary -> secondary -> accent palette
    vec3 col;
    if (vColorMix < 0.55) {
      col = mix(uColorPrimary, uColorSecondary, vColorMix / 0.55);
    } else {
      col = mix(uColorSecondary, uColorAccent, (vColorMix - 0.55) / 0.45);
    }

    // Subtle white-hot center on edge/high-intensity particles
    float hotCore = core * (0.28 + vEdge * 0.42);
    col = mix(col, vec3(1.0, 0.99, 1.0), clamp(hotCore, 0.0, 0.85));

    float alpha = glow * vTwinkle * clamp(vIntensity, 0.0, 1.5) * 0.68;
    gl_FragColor = vec4(col * (0.85 + core * 0.55), alpha);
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
    float depth = max(1.5, -mvPosition.z);

    float taper = pow(life, 0.55);
    float sparkle = 0.88 + 0.12 * sin(uTime * 11.0 + aSeed * 37.0);
    gl_PointSize = clamp(aSize * taper * sparkle * (165.0 / depth) * uPixelRatio, 0.0, 48.0 * uPixelRatio);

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
    float halo = exp(-d2 * 11.0) * 0.62;

    float mixT = clamp(vColorMix + (1.0 - vLife) * 0.35 + 0.05 * sin(vSeed * 19.0), 0.0, 1.0);
    vec3 col = mix(uTrailA, uTrailB, mixT);
    col = mix(col, vec3(1.0), core * (0.45 * vLife + 0.15));

    float alpha = (core + halo) * vLife * vLife * 0.92;
    gl_FragColor = vec4(col * 1.15, alpha);
  }
`;
