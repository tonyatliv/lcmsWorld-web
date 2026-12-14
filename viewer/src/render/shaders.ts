/**
 * Shared GLSL pieces. The height function is included verbatim in both the grid and
 * exact vertex shaders so CPU and GPU agree. The lighting follows the original C++ model
 * (one point light, flat per-face normals); its numbers are in LIGHTING_CONFIG.
 */

export const HEIGHT_FN = `
uniform float uGain;
uniform float uClampN;
uniform float uTClampN;      // t(clampN), for the colour coordinate
uniform int uMode;           // 0 linear, 1 sqrt, 2 log
uniform float uIntensityMax;
uniform float uSy;           // height stretch
uniform float uHEIGHT;
uniform float uFloor;        // noise floor: heights and colours use max(0, intensity - floor); 0 = off

float heightT(float intensity) {
  float n = min(max(intensity - uFloor, 0.0) * uGain / uIntensityMax, uClampN);
  float t;
  if (uMode == 0) t = n;
  else if (uMode == 1) t = sqrt(n);
  else t = log2(1.0 + n * uIntensityMax) / log2(1.0 + uIntensityMax);
  return t;
}
`;

/**
 * "Magnify" lens (app/magnify.ts): the main view's time axis is stretched by a factor M
 * inside a window around the screen centre and shifted outwards beyond it, so the data
 * either side stays continuous. Applied to world z (camera-relative) before projection.
 * uWarp = (window centre z, half width, M, mode); M <= 1 is off. mode: 0 draw everything,
 * 1 hide what touches the window (the summed MS1 tiles), 2 hide what lies outside it
 * (the mobility slabs drawn inside the lens).
 */
export const WARP_FN = `
uniform vec4 uWarp;
float warpZ(float z) {
  if (uWarp.z <= 1.0 || uWarp.y <= 0.0) return z;
  float d = z - uWarp.x;
  if (abs(d) <= uWarp.y) return uWarp.x + d * uWarp.z;
  return z + sign(d) * (uWarp.z - 1.0) * uWarp.y;
}
// true when the z range [z0, z1] touches the window
bool touchesWindow(float z0, float z1) {
  return uWarp.z > 1.0 && max(z0, z1) > uWarp.x - uWarp.y && min(z0, z1) < uWarp.x + uWarp.y;
}
`;

/** No lens: uWarp for draws outside the magnify mode. */
export const NO_WARP: [number, number, number, number] = [0, 0, 1, 0];

/* ======================================================================================
 * LIGHTING CONFIGURATION  -  edit the numbers here; reload the page to see the change.
 *
 *   colour = ramp colour * (ambient + power * cosTheta) + specular * power * cosAlpha^shininess
 *   power  = brightness * (height / distance to the light)^2
 *
 * cosTheta: angle between the face normal and the direction to the light (1 = face-on).
 * Faces turned away from the light get the ambient level only.
 * World units: the ground plane is 1.78 wide (m/z) by 1.0 deep (time) before stretching.
 * ==================================================================================== */
export const LIGHTING_CONFIG = {
  /** "Uniform lighting" (View menu) when a file is first opened and after Reset view.
   * false = the point light below is on. */
  uniformByDefault: false,
  /** Light every face gets regardless of direction. Lower = stronger contrast between
   * lit and unlit faces. (C++ original: 0.7) */
  ambient: 0.6,
  /** Extra light on a face-up surface directly under the light. ambient + brightness
   * above 1 washes colours out towards white. (C++ original: 0.554) */
  brightness: 0.8,
  /** Height of the light above the ground plane, world units. Lower = a more local pool
   * of light with a stronger fall-off towards the far corners. (C++ original: 3.9) */
  height: 1.4,
  /** Where the light hangs over the plane: 0 = lowest m/z edge, 1 = highest m/z edge.
   * fixes.md F3: centred over the middle of the file. */
  mzPosition: 0.5,
  /** 0 = start-of-run edge, 1 = end-of-run edge (the edge nearest the opening camera). */
  timePosition: 0.5,
  /** Strength of the white highlight. 0 = none. (C++ original: 0.28) */
  specular: 0.25,
  /** Tightness of the highlight: higher = smaller, sharper. (C++ original: 5) */
  shininess: 5,
  /** true: when the view is stretched the light is raised by the same factor (and its
   * power kept constant), so the lit area still covers the stretched plane. */
  followStretch: true,
};
/* ============================== end of lighting configuration ========================= */

/* ======================================================================================
 * WIREFRAME CONFIGURATION (the dark lines along the edges of the data points)
 * As in the C++ original: the lines ignore the light and are the surface colour
 * multiplied by `brightness` (C++: ambient 0.2, light power 0), drawn solid.
 * ==================================================================================== */
export const WIREFRAME_CONFIG = {
  /** Line colour = surface colour x this. 0 = black lines, 1 = invisible. (C++: 0.2) */
  brightness: 0.45,
  /** 1 = solid lines, lower = see-through. (C++: 1) */
  opacity: 0.6,
  /** How far the lines are pulled towards the camera in depth so they are not hidden by
   * the face they lie on (fraction of the depth range). Too small: lines break up or
   * vanish, vertical ones first. Too large: lines show through thin walls. */
  depthBias: 2e-5,
  /** Unless View > "Show small values" is ticked, lines are left off data whose height
   * is below this fraction of the full height scale, so the flat base is not covered
   * in lines. (C++ baseRemoval: 3.5 / 3 vertices / 3500 = 0.00033; before: 0.002)
   * Documentation only: the run-time value is View > "Small-value decimals"
   * (cutoff = 10^-d; the default 3.5 reproduces this number). */
  smallCutoff: 0.00033,
  /** Full-detail data points: lines are dropped where they would be too dense. The
   * measure is the on-screen spacing of neighbouring lines: the smaller of a data
   * point width (m/z) and depth (one scan in time), in pixels. No lines at
   * fadeStartPx or closer, full strength from fadeFullPx. 0 and 0 = always draw every
   * line (the C++ original). */
  fadeStartPx: 2,
  fadeFullPx: 5,
  /** The same two numbers for the coarse (far-away, averaged) tiles, measured on the
   * smaller side of one grid cell. Kept high: outlining every cell of a distant tile turns
   * the whole picture dark. */
  gridFadeStartPx: 3,
  gridFadeFullPx: 8,
};
/* ============================== end of wireframe configuration ======================== */

/* ======================================================================================
 * THIN PEAK CONFIGURATION
 * A data point with no close neighbour is drawn as a spike with a sloping shoulder on
 * each side. Each shoulder is at least this many screen pixels wide at its base, so a
 * lone peak is never thinner than twice this, however far away or side-on it is.
 * (Before: 0.5.)
 * ==================================================================================== */
export const THIN_PEAK_CONFIG = {
  minShoulderPx: 1.5,
};
/* ============================== end of thin peak configuration ======================== */

/**
 * Lighting state for the current frame, in camera-relative world coordinates.
 * main.ts render() fills it in once per frame, before anything is drawn; the
 * renderers read it when they set their uniforms.
 */
export const lighting = {
  lightPos: [0, LIGHTING_CONFIG.height, 0] as [number, number, number],
  eyePos: [0, 1, 1] as [number, number, number],
  /** (light height / LIGHT_HEIGHT)^2: keeps the brightness under the light constant
   * when the light is raised because the view is stretched. */
  gain: 1,
};

/** Height of the light above the ground plane, world units. */
export const LIGHT_HEIGHT = LIGHTING_CONFIG.height;

const glsl = (x: number): string => (Number.isFinite(x) ? x : 0).toFixed(6);

/**
 * Shared fragment code. The colour is taken from the 512-entry ramp with linear
 * interpolation between neighbouring entries, so a face shows a continuous gradient
 * (not one band per ramp entry). By default the normal is one per triangle (from
 * screen-space derivatives), so every face of a data point is a distinct flat shade.
 * With "Smooth surface" on, the renderers pass a per-vertex normal averaged from the
 * neighbouring faces instead (litColour), interpolated across each face.
 * "Uniform lighting" (uFlatLighting = 1) shows the plain colour.
 */
export const FRAG_COMMON = `
uniform sampler2D uRamp;
uniform vec3 uLightPos;      // camera-relative world position of the light
uniform vec3 uEyePos;        // camera-relative world position of the camera
uniform float uLightGain;    // see lighting.gain
uniform float uFlatLighting;
uniform float uPickDepth;    // 1 in the depth-pick pass (render/depthPick.ts): write depth, not colour

// The fragment's depth (0..1) as 24 bits in R, G, B; alpha 1 marks "drawn" (pick/depth.ts decodes it).
vec4 packDepth24(float z) {
  float v = floor(clamp(z, 0.0, 1.0) * 16777215.0 + 0.5);
  float r = floor(v / 65536.0);
  v -= r * 65536.0;
  float g = floor(v / 256.0);
  float b = v - g * 256.0;
  return vec4(r, g, b, 255.0) / 255.0;
}

const float AMBIENT = ${glsl(LIGHTING_CONFIG.ambient)};
const float LIGHT_K = ${glsl(LIGHTING_CONFIG.brightness * LIGHTING_CONFIG.height * LIGHTING_CONFIG.height)};
const float SPECULAR = ${glsl(LIGHTING_CONFIG.specular)};
const float SHININESS = ${glsl(Math.max(0.01, LIGHTING_CONFIG.shininess))};

vec3 rampColour(float coord) {
  float f = clamp(coord, 0.0, 1.0) * 511.0;
  int i0 = min(int(f), 511);
  int i1 = min(i0 + 1, 511);
  return mix(texelFetch(uRamp, ivec2(i0, 0), 0).rgb, texelFetch(uRamp, ivec2(i1, 0), 0).rgb, f - float(i0));
}

vec4 wireColour(float coord, float fade) {
  return vec4(rampColour(coord) * ${glsl(WIREFRAME_CONFIG.brightness)}, ${glsl(WIREFRAME_CONFIG.opacity)} * fade);
}

// One normal per triangle. Very zoomed in, the change of vWorld from one pixel to
// the next can round to exactly zero on some mobile GPUs (seen on a Mali phone), which
// made the normal zero/NaN and drew dark screen-vertical stripes over flat ground.
// A degenerate derivative falls back to the ground's normal (straight up).
vec3 flatNormal(vec3 vWorld) {
  vec3 c = cross(dFdx(vWorld), dFdy(vWorld));
  float c2 = dot(c, c);
  return (c2 > 0.0 && c2 == c2) ? c * inversesqrt(c2) : vec3(0.0, 1.0, 0.0);
}

// Lit colour for a given normal (either side of the face; the side facing the viewer is used).
vec4 litColour(vec3 vWorld, float vColorCoord, vec3 n) {
  vec3 base = rampColour(vColorCoord);
  if (uFlatLighting > 0.5) return vec4(base, 1.0);
  vec3 toEye = normalize(uEyePos - vWorld);
  if (dot(n, toEye) < 0.0) n = -n;                        // always the side facing the viewer
  vec3 toLight = uLightPos - vWorld;
  float d2 = max(dot(toLight, toLight), 1e-6);
  vec3 l = toLight * inversesqrt(d2);
  float power = LIGHT_K * uLightGain / d2;
  float cosTheta = clamp(dot(n, l), 0.0, 1.0);
  float cosAlpha = clamp(dot(toEye, reflect(-l, n)), 0.0, 1.0);
  float spec = SPECULAR * power * pow(max(cosAlpha, 1e-4), SHININESS);
  vec3 col = base * (AMBIENT + power * cosTheta) + vec3(spec);
  return vec4(min(col, vec3(1.0)), 1.0);
}

vec4 shaded(vec3 vWorld, float vColorCoord) {
  return litColour(vWorld, vColorCoord, flatNormal(vWorld));
}

// A smooth normal from the vertex shader, or the flat one if it is unusable (zero length).
vec3 smoothOr(vec3 vNormal, vec3 vWorld) {
  float n2 = dot(vNormal, vNormal);
  return (n2 > 1e-12 && n2 == n2) ? vNormal * inversesqrt(n2) : flatNormal(vWorld);
}
`;
