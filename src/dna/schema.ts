/**
 * Visual DNA — the renderer-agnostic feature space extracted from audio.
 * Renderers are the only place semantic interpretation happens; nothing in
 * here should assume a specific renderer's needs (e.g. no "bassEnergy" field —
 * see bandEnergies, a generic N-band decomposition).
 */

export interface BandDefinition {
  id: string;
  loHz: number;
  hiHz: number;
}

export interface SoundEvent {
  timeSeconds: number;
  strength: number;
}

export interface TrackEvents {
  bandDefinitions: BandDefinition[];
  onsets: SoundEvent[];
  beats: SoundEvent[];
}

/** Per-hop columnar arrays. Index i across every array refers to the same hop. */
export interface Timeline {
  hopSeconds: number;
  frameCount: number;
  t: Float32Array;
  rms: Float32Array;
  energy: Float32Array;
  zcr: Float32Array;
  spectralCentroid: Float32Array;
  spectralFlux: Float32Array;
  spectralRolloff: Float32Array;
  spectralSpread: Float32Array;
  loudness: Float32Array;
  mfcc: Float32Array[];
  chroma: Float32Array[];
  bandEnergies: Float32Array[];
  pitchHz: Float32Array;
  pitchClarity: Float32Array;
}

export interface TrackSummary {
  durationSeconds: number;
  bpm: number | null;
  bpmConfidence: number;
  meanRms: number;
  meanEnergy: number;
  meanSpectralCentroid: number;
  meanSpectralFlux: number;
  dominantChroma: number;
  voicedFraction: number;
  meanPitchHz: number | null;
}

export interface VisualDNA {
  schemaVersion: 1;
  provenance: {
    fileHash: string;
    decodedSampleRate: number;
    durationSeconds: number;
    bufferSize: number;
    hopSize: number;
  };
  summary: TrackSummary;
  timeline: Timeline;
  events: TrackEvents;
}
