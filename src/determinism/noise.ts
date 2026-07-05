import { createNoise2D, createNoise3D } from "simplex-noise";
import type { SeededRng } from "./prng";

export interface NoiseFieldFactory {
  createSimplex2D(label?: string): (x: number, y: number) => number;
  createSimplex3D(label?: string): (x: number, y: number, z: number) => number;
}

/** Builds seeded noise fields off a renderer's own SeededRng instance. */
export function createNoiseFieldFactory(rng: SeededRng): NoiseFieldFactory {
  return {
    createSimplex2D(label = "noise2d") {
      const forked = rng.fork(label);
      return createNoise2D(() => forked.float());
    },
    createSimplex3D(label = "noise3d") {
      const forked = rng.fork(label);
      return createNoise3D(() => forked.float());
    },
  };
}
