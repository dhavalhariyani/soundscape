import type { NoiseFieldFactory } from "../determinism/noise";
import type { SeededRng } from "../determinism/prng";
import type { VisualDNA } from "../dna/schema";

export type DeterminismClass = "bit-exact" | "visual-seeded";
export type ContextKind = "2d" | "webgl2";

export interface RendererCapabilities {
  id: string;
  version: number;
  displayName: string;
  contextKind: ContextKind;
  determinism: DeterminismClass;
  supportsLive: boolean;
}

export interface LiveFeatures {
  /** 0-1 normalized time-domain amplitude snapshot from AnalyserNode. */
  amplitude: Float32Array;
  /** 0-1 normalized frequency-bin snapshot from AnalyserNode. */
  frequency: Uint8Array;
  rms: number;
  /** AudioContext sample rate — lets live-mode consumers (e.g. cosmetic pitch detection) interpret `amplitude` in Hz. */
  sampleRate: number;
}

export interface RendererMount {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  rng: SeededRng;
  noise: NoiseFieldFactory;
  dna: VisualDNA;
}

export type RenderFrameRequest =
  | { frameIndex: number }
  | { frameIndex: "final" };

/**
 * Contract every renderer implements — current 2D/CPU renderers and future
 * GPU/WebGL ones alike. A fresh instance is created per render (live, final,
 * export-at-scale) rather than resized in place; this is what makes "export
 * is a coordinate transform, not an upscale" hold for every renderer,
 * including future stateful/GPU ones.
 */
export interface SoundscapeRenderer {
  readonly capabilities: RendererCapabilities;
  init(mount: RendererMount): void;
  /** Cosmetic only — never part of the determinism contract. */
  liveFrame?(live: LiveFeatures, frameIndex: number): void;
  /** Deterministic — pure function of (state from init, frameIndex/'final'). */
  renderFrame(req: RenderFrameRequest): void;
  dispose(): void;
}

export interface RendererFactory {
  capabilities: RendererCapabilities;
  create(): SoundscapeRenderer;
}
