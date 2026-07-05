import { describe, expect, it } from "vitest";
import { buildDNA } from "../../src/dna/buildDNA";
import { quantizeDNA } from "../../src/dna/quantize";
import { syntheticPCM } from "../../src/dna/syntheticFixture";

describe("buildDNA determinism", () => {
  it("produces identical output across two runs on the same input", () => {
    const pcm = syntheticPCM(2);
    const config = { fileHash: "test-fixture", sampleRate: 44100 };

    const dnaA = quantizeDNA(buildDNA(pcm, config));
    const dnaB = quantizeDNA(buildDNA(pcm, config));

    expect(serialize(dnaA)).toBe(serialize(dnaB));
  });

  it("produces a plausible feature set from a real signal", () => {
    const pcm = syntheticPCM(2);
    const dna = quantizeDNA(buildDNA(pcm, { fileHash: "test-fixture", sampleRate: 44100 }));

    expect(dna.timeline.frameCount).toBeGreaterThan(0);
    expect(dna.timeline.rms.length).toBe(dna.timeline.frameCount);
    expect(dna.summary.meanRms).toBeGreaterThan(0);
    expect(dna.timeline.mfcc.length).toBeGreaterThan(0);
    expect(dna.timeline.chroma.length).toBe(12);
    expect(dna.events.bandDefinitions.length).toBe(6);
  });
});

function serialize(dna: unknown): string {
  return JSON.stringify(dna, (_key, value) => {
    if (value instanceof Float32Array) return Array.from(value);
    return value;
  });
}
