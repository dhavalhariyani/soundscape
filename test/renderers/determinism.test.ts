import { createCanvas } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import { createNoiseFieldFactory } from "../../src/determinism/noise";
import { SeededRng } from "../../src/determinism/prng";
import { deriveSeed } from "../../src/determinism/seed";
import { buildDNA } from "../../src/dna/buildDNA";
import { quantizeDNA } from "../../src/dna/quantize";
import { attachBeats } from "../../src/dna/attachBeats";
import { registry, listRenderers } from "../../src/renderers/registry";
import type { RendererMount } from "../../src/renderers/contract";
import { syntheticPCM } from "../../src/dna/syntheticFixture";

// A hand-built "golden DNA" fixture, independent of the real decode/Meyda
// pipeline, so these tests isolate renderer determinism from analysis
// determinism (which is covered separately in test/dna/buildDNA.test.ts).
const goldenDNA = quantizeDNA(buildDNA(syntheticPCM(3), { fileHash: "golden-fixture", sampleRate: 44100 }));

const SIZE = 128;

function renderOnce(rendererId: string, seed: string) {
  const factory = registry[rendererId];
  const canvas = createCanvas(SIZE, SIZE);
  const ctx = canvas.getContext("2d") as unknown as CanvasRenderingContext2D;
  const rng = new SeededRng(seed);
  const mount: RendererMount = {
    ctx,
    width: SIZE,
    height: SIZE,
    rng,
    noise: createNoiseFieldFactory(rng),
    dna: goldenDNA,
  };
  const renderer = factory.create();
  renderer.init(mount);
  renderer.renderFrame({ frameIndex: "final" });
  renderer.dispose();
  return Buffer.from(ctx.getImageData(0, 0, SIZE, SIZE).data);
}

describe("renderer determinism (all bit-exact renderers)", () => {
  const renderers = [...listRenderers(), registry.null];

  for (const factory of renderers) {
    const { id, determinism } = factory.capabilities;
    if (determinism !== "bit-exact") continue;

    it(`${id}: identical seed -> identical pixels, across two independent renders`, () => {
      const seed = deriveSeed("golden-fixture", id, factory.capabilities.version, "test-seed");
      const a = renderOnce(id, seed);
      const b = renderOnce(id, seed);
      expect(a.equals(b)).toBe(true);
    });

    it(`${id}: different seed -> different pixels (sanity check the seed is actually used)`, () => {
      const seedA = deriveSeed("golden-fixture", id, factory.capabilities.version, "seed-a");
      const seedB = deriveSeed("golden-fixture", id, factory.capabilities.version, "seed-b");
      const a = renderOnce(id, seedA);
      const b = renderOnce(id, seedB);
      expect(a.equals(b)).toBe(false);
    });
  }
});

describe("null renderer contract-stability smoke test", () => {
  it("registers, mounts, and renders through the full contract without throwing", () => {
    expect(() => renderOnce("null", "smoke-test-seed")).not.toThrow();
  });
});

describe("attachBeats", () => {
  it("leaves DNA unchanged when no AudioBuffer-dependent tempo is available (Node has no AudioContext)", async () => {
    // attachBeats requires a real AudioBuffer (main-thread-only, per the
    // determinism contract's worker boundary); this just confirms it fails
    // closed (bpm stays null) rather than throwing when called without one.
    await expect(attachBeats(goldenDNA, undefined as unknown as AudioBuffer)).resolves.toEqual(goldenDNA);
  });
});
