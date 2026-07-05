import type { SeededRng } from "../../determinism/prng";

/** Deterministic HSL color helpers seeded from a renderer's own rng stream. */
export function pickHue(rng: SeededRng): number {
  return rng.range(0, 360);
}

export function hsl(h: number, s: number, l: number, a = 1): string {
  return `hsla(${h % 360}, ${s}%, ${l}%, ${a})`;
}
