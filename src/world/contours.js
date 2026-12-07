// Contour lines (the 'alt' terrain overlay): drawn in the terrain material's fragment shader from the world height,
// so they stay crisp at any zoom. Minor line every CONTOUR_MINOR m of real altitude, bold every CONTOUR_MAJOR m;
// minor lines fade out when they would be closer than a few pixels; dead-flat ground (village plaza) gets no line.
import { altUniform, altScaleUniform } from './altitude.js';

export const CONTOUR_MINOR = 25;
export const CONTOUR_MAJOR = 100;
/** shared uniforms: uContour 0..1 (overlay on/off), real altitude = uAltOffset + world y x uAltScale (src/world/altitude.js) */
const U = { uContour: { value: 0 }, uAltOffset: altUniform, uAltScale: altScaleUniform };

/** show / hide the contour lines on every patched material */
export function setContours(on) { U.uContour.value = on ? 1 : 0; }

const FRAG = `
  if (uContour > 0.0) {
    float alt = vAltW.y * uAltScale + uAltOffset;
    float w = max(fwidth(alt), 1e-3);                     // metres of altitude per pixel
    vec3 fn = normalize(cross(dFdx(vAltW), dFdy(vAltW)));
    float flat0 = smoothstep(0.9990, 0.99985, abs(fn.y)); // dead-flat ground: no line smeared over it
    float dMin = abs(fract(alt / ${CONTOUR_MINOR}.0 + 0.5) - 0.5) * ${CONTOUR_MINOR}.0;
    float dMaj = abs(fract(alt / ${CONTOUR_MAJOR}.0 + 0.5) - 0.5) * ${CONTOUR_MAJOR}.0;
    float minor = (1.0 - smoothstep(0.4 * w, 1.3 * w, dMin)) * (1.0 - smoothstep(${(CONTOUR_MINOR / 8).toFixed(1)}, ${(CONTOUR_MINOR / 4).toFixed(1)}, w));
    float major = 1.0 - smoothstep(0.9 * w, 2.2 * w, dMaj);
    float a = max(minor * 0.55, major * 0.9) * uContour * (1.0 - flat0);
    outgoingLight = mix(outgoingLight, outgoingLight * vec3(0.3, 0.34, 0.55), a); // darken: readable by day and night
  }
  #include <opaque_fragment>`;

/** patch a MeshLambertMaterial so it can draw contour lines (call once, before its first render) */
export function addContours(mat) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uContour = U.uContour;
    sh.uniforms.uAltOffset = U.uAltOffset;
    sh.uniforms.uAltScale = U.uAltScale;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vAltW;')
      .replace('#include <project_vertex>', '#include <project_vertex>\n  vAltW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vAltW;\nuniform float uContour;\nuniform float uAltOffset;\nuniform float uAltScale;')
      .replace('#include <opaque_fragment>', FRAG);
  };
  mat.customProgramCacheKey = () => 'peakside-contours-v3';
}
