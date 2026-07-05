import { createNoiseFieldFactory } from "../determinism/noise";
import { SeededRng } from "../determinism/prng";
import { deriveSeed } from "../determinism/seed";
import type { VisualDNA } from "../dna/schema";
import type { RendererFactory, SoundscapeRenderer } from "../renderers/contract";
import { createCanvas, get2DContext } from "./canvasPool";

export interface FinalRenderOptions {
  factory: RendererFactory;
  dna: VisualDNA;
  userSeed: string;
  width: number;
  height: number;
}

export interface FinalRenderResult {
  canvas: HTMLCanvasElement;
  renderer: SoundscapeRenderer;
  seed: string;
}

/**
 * Builds a fresh renderer instance and runs the deterministic 'final'
 * artwork pass into a fresh canvas. Called identically for on-screen
 * preview and for export (just with different width/height) — the renderer
 * never resizes in place, so this is a pure re-render, not an upscale.
 */
export function renderFinalArtwork(opts: FinalRenderOptions): FinalRenderResult {
  const { factory, dna, userSeed, width, height } = opts;
  const seed = deriveSeed(dna.provenance.fileHash, factory.capabilities.id, factory.capabilities.version, userSeed);
  const rng = new SeededRng(seed);
  const noise = createNoiseFieldFactory(rng);

  const canvas = createCanvas(width, height);
  const ctx = get2DContext(canvas);

  const renderer = factory.create();
  renderer.init({ ctx, width, height, rng, noise, dna });
  renderer.renderFrame({ frameIndex: "final" });

  return { canvas, renderer, seed };
}
