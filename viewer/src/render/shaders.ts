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
uniform float uCamDist; // camera distance (F10 zoom-flash fade)

// F10: geometry much nearer the camera than the target pops during wheel
// zoom (a 1 px stick at 1/10 the target distance is 10 px wide). Fragments
// closer than NEAR_FADE_MIN than the target are discarded; between
// NEAR_FADE_MIN and NEAR_FADE_MAX they dissolve through a 4x4 ordered dither.
const float NEAR_FADE_MIN = 0.15; // eye depth / camera distance
const float NEAR_FADE_MAX = 0.40;
void nearFade() {
  float r = (1.0 / gl_FragCoord.w) / uCamDist;
  if (r < NEAR_FADE_MIN) discard;
  if (r < NEAR_FADE_MAX) {
    int x = int(mod(gl_FragCoord.x, 4.0));
    int y = int(mod(gl_FragCoord.y, 4.0));
    // row-major 4x4 Bayer matrix / 16
    int c = x + y * 4;
    int bayer[16];
    bayer[0]=0; bayer[1]=8; bayer[2]=2; bayer[3]=10;
    bayer[4]=12; bayer[5]=4; bayer[6]=14; bayer[7]=6;
    bayer[8]=3; bayer[9]=11; bayer[10]=1; bayer[11]=9;
    bayer[12]=15; bayer[13]=7; bayer[14]=13; bayer[15]=5;
    float threshold = (float(bayer[c]) + 0.5) / 16.0;
    if ((r - NEAR_FADE_MIN) / (NEAR_FADE_MAX - NEAR_FADE_MIN) < threshold) discard;
  }
}

vec4 shaded(vec3 vWorld, float vColorCoord) {
  vec3 n = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
  float diff = max(dot(n, normalize(uLightDir)), 0.0);
  float light = 0.45 + mix(diff, 1.0, uFlatLighting) * 0.55;
  int idx = clamp(int(vColorCoord * 255.0 + 0.5), 0, 255);
  vec3 col = texelFetch(uRamp, ivec2(idx, 0), 0).rgb * light;
  return vec4(col, 1.0);
}
`;
