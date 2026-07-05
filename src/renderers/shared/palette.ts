import type { SeededRng } from "../../determinism/prng";

/** Deterministic HSL color helpers seeded from a renderer's own rng stream. */
export function pickHue(rng: SeededRng): number {
  return rng.range(0, 360);
}

export function hsl(h: number, s: number, l: number, a = 1): string {
  return `hsla(${((h % 360) + 360) % 360}, ${s}%, ${l}%, ${a})`;
}

/**
 * A small harmonious color scheme, so a renderer's palette reads as one
 * considered piece rather than N independently-random hues. `hues` holds
 * 3 accent colors related by a classic color-wheel scheme (analogous,
 * triadic, or split-complementary); `background`/`paper` are dark,
 * desaturated variants of the base hue for depth; `ink` is a warm
 * highlight used for grain/contour/stroke work that needs to read against
 * the dark background regardless of the accent hues.
 */
export interface Palette {
  hues: [number, number, number];
  background: string;
  paper: string;
  ink: string;
}

export function createPalette(rng: SeededRng, baseHue: number): Palette {
  const schemeRoll = rng.float();
  let hues: [number, number, number];
  if (schemeRoll < 0.34) {
    hues = [baseHue, (baseHue + 26) % 360, (baseHue - 26 + 360) % 360];
  } else if (schemeRoll < 0.67) {
    hues = [baseHue, (baseHue + 120) % 360, (baseHue + 240) % 360];
  } else {
    hues = [baseHue, (baseHue + 150) % 360, (baseHue + 210) % 360];
  }
  return {
    hues,
    background: hsl(baseHue, 30, 5),
    paper: hsl(baseHue, 26, 9),
    ink: hsl((baseHue + 42) % 360, 60, 90),
  };
}

/** Maps a track's dominant chroma (0-11, i.e. a pitch class) onto a base hue. */
export function hueFromChroma(chroma: number): number {
  return ((chroma % 12) / 12) * 360;
}

function hslToRgbTuple(h: number, s: number, l: number): [number, number, number] {
  s /= 100;
  l /= 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

/** Fast HSL->RGB for pixel-buffer painting (avoids string parsing per pixel). */
export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  return hslToRgbTuple(((h % 360) + 360) % 360, s, l);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Interpolates between two hues along the shorter arc of the color wheel. */
function lerpHue(a: number, b: number, t: number): number {
  let diff = ((b - a + 540) % 360) - 180;
  return (a + diff * t + 360) % 360;
}

/** Blends two RGB colors component-wise (t=0 -> a, t=1 -> b). */
export function lerpRgb(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

export { lerpHue };
