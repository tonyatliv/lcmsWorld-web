/**
 * Shared GLSL pieces. The height function is included verbatim in both the grid and
 * exact vertex shaders so CPU and GPU agree. The lighting is the original C++ model
 * (PLAN_FIX4 H4): see FRAG_COMMON.
 */

export const HEIGHT_FN = `
uniform float uGain;
uniform float uClampN;
uniform float uTClampN;      // t(clampN), for the colour coordinate
uniform int uMode;           // 0 linear, 1 sqrt, 2 log
uniform float uIntensityMax;
uniform float uSy;           // height stretch
uniform float uHEIGHT;

float heightT(float intensity) {
  float n = min(intensity * uGain / uIntensityMax, uClampN);
  float t;
  if (uMode == 0) t = n;
  else if (uMode == 1) t = sqrt(n);
  else t = log2(1.0 + n * uIntensityMax) / log2(1.0 + uIntensityMax);
  return t;
}
`;

/**
 * Lighting state for the current frame, in camera-relative world coordinates.
 * main.ts render() fills it in once per frame, before anything is drawn; the
 * renderers read it when they set their uniforms.
 */
export const lighting = {
  lightPos: [0, 3.9, 0] as [number, number, number],
  eyePos: [0, 1, 1] as [number, number, number],
  /** (light height / LIGHT_HEIGHT)^2: keeps the brightness at the plane centre constant
   * when the light is raised because the view is stretched. */
  gain: 1,
};

/** Height of the light above the ground plane, world units (C++: 546000 / 140000). */
export const LIGHT_HEIGHT = 3.9;

/**
 * Original C++ lighting (files/fragment.txt, Render.cpp readyTiles):
 *   colour = base * (AMBIENT + power * cosTheta) + SPECULAR * power * cosAlpha^5
 *   power  = LIGHT_K / distance^2          (one light, high above the plane centre)
 *   cosTheta = angle between the FACE normal and the direction to the light
 *   cosAlpha = angle between the direction to the eye and the mirrored light direction
 * The normal is one per triangle (from screen-space derivatives); it is never
 * averaged or smoothed between faces, so every face of a data point is a distinct
 * flat shade: tops are bright (about 1.25 x colour), vertical sides get ambient only.
 * "Uniform lighting" (uFlatLighting = 1) shows the plain colour.
 */
export const FRAG_COMMON = `
uniform sampler2D uRamp;
uniform vec3 uLightPos;      // camera-relative world position of the light
uniform vec3 uEyePos;        // camera-relative world position of the camera
uniform float uLightGain;    // see lighting.gain
uniform float uFlatLighting;

const float AMBIENT = 0.7;    // C++ normalAmbientLevel
const float LIGHT_K = 8.431;  // C++ LightPower 6610 / (140000/5000)^2: power 0.554 at the plane centre
const float SPECULAR = 0.28;  // C++ ambient * 0.4

vec4 shaded(vec3 vWorld, float vColorCoord) {
  int idx = clamp(int(vColorCoord * 511.0 + 0.5), 0, 511);
  vec3 base = texelFetch(uRamp, ivec2(idx, 0), 0).rgb;
  if (uFlatLighting > 0.5) return vec4(base, 1.0);
  vec3 n = normalize(cross(dFdx(vWorld), dFdy(vWorld))); // flat: one normal per triangle
  vec3 toEye = normalize(uEyePos - vWorld);
  if (dot(n, toEye) < 0.0) n = -n;                        // always the side facing the viewer
  vec3 toLight = uLightPos - vWorld;
  float d2 = max(dot(toLight, toLight), 1e-6);
  vec3 l = toLight * inversesqrt(d2);
  float power = LIGHT_K * uLightGain / d2;
  float cosTheta = clamp(dot(n, l), 0.0, 1.0);
  float cosAlpha = clamp(dot(toEye, reflect(-l, n)), 0.0, 1.0);
  float spec = SPECULAR * power * cosAlpha * cosAlpha * cosAlpha * cosAlpha * cosAlpha;
  vec3 col = base * (AMBIENT + power * cosTheta) + vec3(spec);
  return vec4(min(col, vec3(1.0)), 1.0);
}
`;
