import type { VisualDNA } from "./schema";

/** Rounds a float to `sig` significant digits. */
export function q(value: number, sig = 5): number {
  if (value === 0 || !Number.isFinite(value)) return value;
  const magnitude = Math.ceil(Math.log10(Math.abs(value)));
  const factor = Math.pow(10, sig - magnitude);
  return Math.round(value * factor) / factor;
}

function qArray(arr: Float32Array, sig = 5): Float32Array {
  const out = new Float32Array(arr.length);
  for (let i = 0; i < arr.length; i++) out[i] = q(arr[i], sig);
  return out;
}

/**
 * Single choke point absorbing decoder float noise before a VisualDNA is
 * frozen. Everything downstream (seeding, rendering) reads already-quantized
 * values and never needs to think about this again.
 */
export function quantizeDNA(dna: VisualDNA, sig = 5): VisualDNA {
  const t = dna.timeline;
  return {
    ...dna,
    summary: {
      ...dna.summary,
      meanRms: q(dna.summary.meanRms, sig),
      meanEnergy: q(dna.summary.meanEnergy, sig),
      meanSpectralCentroid: q(dna.summary.meanSpectralCentroid, sig),
      meanSpectralFlux: q(dna.summary.meanSpectralFlux, sig),
      voicedFraction: q(dna.summary.voicedFraction, sig),
      meanPitchHz: dna.summary.meanPitchHz === null ? null : q(dna.summary.meanPitchHz, sig),
      bpmConfidence: q(dna.summary.bpmConfidence, sig),
    },
    timeline: {
      ...t,
      rms: qArray(t.rms, sig),
      energy: qArray(t.energy, sig),
      zcr: qArray(t.zcr, sig),
      spectralCentroid: qArray(t.spectralCentroid, sig),
      spectralFlux: qArray(t.spectralFlux, sig),
      spectralRolloff: qArray(t.spectralRolloff, sig),
      spectralSpread: qArray(t.spectralSpread, sig),
      loudness: qArray(t.loudness, sig),
      mfcc: t.mfcc.map((a) => qArray(a, sig)),
      chroma: t.chroma.map((a) => qArray(a, sig)),
      bandEnergies: t.bandEnergies.map((a) => qArray(a, sig)),
      pitchHz: qArray(t.pitchHz, sig),
      pitchClarity: qArray(t.pitchClarity, sig),
    },
    events: {
      ...dna.events,
      onsets: dna.events.onsets.map((e) => ({ ...e, strength: q(e.strength, sig) })),
      beats: dna.events.beats.map((e) => ({ ...e, strength: q(e.strength, sig) })),
    },
  };
}
