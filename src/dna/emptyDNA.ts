import { defaultBandDefinitions } from "./bands";
import type { VisualDNA } from "./schema";

/**
 * Placeholder DNA used only to mount a renderer for mic recording's cosmetic
 * live preview, before any real analysis exists (the true VisualDNA is only
 * produced once recording stops — see audio/mic.ts). Never used for the
 * deterministic final artwork.
 */
export function createEmptyDNA(): VisualDNA {
  return {
    schemaVersion: 1,
    provenance: { fileHash: "live", decodedSampleRate: 44100, durationSeconds: 0, bufferSize: 2048, hopSize: 1024 },
    summary: {
      durationSeconds: 0,
      bpm: null,
      bpmConfidence: 0,
      meanRms: 0,
      meanEnergy: 0,
      meanSpectralCentroid: 0,
      meanSpectralFlux: 0,
      dominantChroma: 0,
      voicedFraction: 0,
      meanPitchHz: null,
    },
    timeline: {
      hopSeconds: 1024 / 44100,
      frameCount: 0,
      t: new Float32Array(0),
      rms: new Float32Array(0),
      energy: new Float32Array(0),
      zcr: new Float32Array(0),
      spectralCentroid: new Float32Array(0),
      spectralFlux: new Float32Array(0),
      spectralRolloff: new Float32Array(0),
      spectralSpread: new Float32Array(0),
      loudness: new Float32Array(0),
      mfcc: [],
      chroma: [],
      bandEnergies: [],
      pitchHz: new Float32Array(0),
      pitchClarity: new Float32Array(0),
    },
    events: { bandDefinitions: defaultBandDefinitions(), onsets: [], beats: [] },
  };
}
