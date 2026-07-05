import { describe, expect, it } from "vitest";
import { SeededRng } from "../../src/determinism/prng";
import { createNoiseFieldFactory } from "../../src/determinism/noise";

describe("SeededRng", () => {
  it("is deterministic for the same seed", () => {
    const a = new SeededRng("seed-1");
    const b = new SeededRng("seed-1");
    const seqA = Array.from({ length: 10 }, () => a.float());
    const seqB = Array.from({ length: 10 }, () => b.float());
    expect(seqA).toEqual(seqB);
  });

  it("differs for different seeds", () => {
    const a = new SeededRng("seed-1");
    const b = new SeededRng("seed-2");
    expect(a.float()).not.toBe(b.float());
  });

  it("fork produces an independent, deterministic sub-stream", () => {
    const base = new SeededRng("seed-1");
    const forkedA = base.fork("particles");
    const forkedB = new SeededRng("seed-1").fork("particles");
    expect(forkedA.float()).toBe(forkedB.float());

    const other = base.fork("color");
    expect(forkedA.float()).not.toBe(other.float());
  });
});

describe("seeded noise", () => {
  it("is deterministic for the same seed and label", () => {
    const noiseA = createNoiseFieldFactory(new SeededRng("seed-1")).createSimplex2D("field");
    const noiseB = createNoiseFieldFactory(new SeededRng("seed-1")).createSimplex2D("field");
    expect(noiseA(0.5, 0.5)).toBe(noiseB(0.5, 0.5));
  });
});
