/**
 * Shared GLSL pieces (S10/B7): the height function is included verbatim in both
 * the grid and exact vertex shaders so CPU and GPU agree (S11 relies on it).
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

export const FRAG_COMMON = `
uniform sampler2D uRamp;
uniform vec3 uLightDir;
uniform float uFlatLighting;

vec4 shaded(vec3 vWorld, float vColorCoord) {
  vec3 n = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
  float diff = max(dot(n, normalize(uLightDir)), 0.0);
  float light = 0.45 + mix(diff, 1.0, uFlatLighting) * 0.55;
  int idx = clamp(int(vColorCoord * 255.0 + 0.5), 0, 255);
  vec3 col = texelFetch(uRamp, ivec2(idx, 0), 0).rgb * light;
  return vec4(col, 1.0);
}
`;
