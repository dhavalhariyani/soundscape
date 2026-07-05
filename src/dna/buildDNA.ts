import Meyda, { type MeydaAudioFeature } from "meyda";
import { PitchDetector } from "pitchy";
import { computeBandEnergies, defaultBandDefinitions } from "./bands";
import { q } from "./quantize";
import type { SoundEvent, TrackSummary, VisualDNA } from "./schema";

export interface BuildDNAConfig {
  fileHash: string;
  sampleRate: number;
  bufferSize?: number;
  hopSize?: number;
  bandCount?: number;
  /** Pitch confidence below this is treated as unvoiced (pitchHz = 0). */
  pitchClarityThreshold?: number;
  /** Local spectral-flux peak must exceed the rolling mean by this factor to count as an onset. */
  onsetSensitivity?: number;
}

// NOTE: "spectralFlux" is deliberately excluded — Meyda v5.6.3's bundled
// implementation references an undeclared variable and throws under strict
// ESM (see node_modules/meyda/dist/node/main.js spectralFlux, line ~611).
// We compute flux ourselves from amplitudeSpectrum below, which also keeps
// it fully within our own determinism guarantees.
const MEYDA_FEATURES: MeydaAudioFeature[] = [
  "rms",
  "energy",
  "zcr",
  "spectralCentroid",
  "spectralRolloff",
  "spectralSpread",
  "loudness",
  "mfcc",
  "chroma",
  "amplitudeSpectrum",
];

/**
 * Pure function over decoded PCM — no DOM/Web Audio dependency, so it's
 * unit-testable in Node and safe to run inside a Web Worker. bpm/bpmConfidence
 * are left as null/0 here; web-audio-beat-detector needs an AudioBuffer and
 * runs on the main thread separately (see audio/mic.ts / main.ts), merging
 * into the summary before the final quantizeDNA pass.
 */
export function buildDNA(pcm: Float32Array, config: BuildDNAConfig): VisualDNA {
  const bufferSize = config.bufferSize ?? 2048;
  const hopSize = config.hopSize ?? 1024;
  const sampleRate = config.sampleRate;
  const bandDefinitions = defaultBandDefinitions(config.bandCount ?? 6);
  const clarityThreshold = config.pitchClarityThreshold ?? 0.85;
  const onsetSensitivity = config.onsetSensitivity ?? 1.5;

  Meyda.sampleRate = sampleRate;
  Meyda.bufferSize = bufferSize;

  const pitchDetector = PitchDetector.forFloat32Array(bufferSize);

  const frameCount = Math.max(0, Math.floor((pcm.length - bufferSize) / hopSize) + 1);

  const t = new Float32Array(frameCount);
  const rms = new Float32Array(frameCount);
  const energy = new Float32Array(frameCount);
  const zcr = new Float32Array(frameCount);
  const spectralCentroid = new Float32Array(frameCount);
  const spectralFlux = new Float32Array(frameCount);
  const spectralRolloff = new Float32Array(frameCount);
  const spectralSpread = new Float32Array(frameCount);
  const loudness = new Float32Array(frameCount);
  const pitchHz = new Float32Array(frameCount);
  const pitchClarity = new Float32Array(frameCount);
  const mfccCols: number[][] = [];
  const chromaCols: number[][] = [];
  const bandCols: number[][] = [];

  let previousAmpSpectrum: number[] | null = null;

  for (let f = 0; f < frameCount; f++) {
    const start = f * hopSize;
    const chunk = pcm.subarray(start, start + bufferSize);

    const features = Meyda.extract(MEYDA_FEATURES, chunk) as unknown as Record<string, unknown>;
    const ampSpectrum = (features.amplitudeSpectrum as number[]) ?? [];

    t[f] = start / sampleRate;
    rms[f] = (features.rms as number) ?? 0;
    energy[f] = (features.energy as number) ?? 0;
    zcr[f] = (features.zcr as number) ?? 0;
    spectralCentroid[f] = (features.spectralCentroid as number) ?? 0;
    spectralFlux[f] = computeSpectralFlux(ampSpectrum, previousAmpSpectrum);
    previousAmpSpectrum = ampSpectrum;
    spectralRolloff[f] = (features.spectralRolloff as number) ?? 0;
    spectralSpread[f] = (features.spectralSpread as number) ?? 0;
    loudness[f] = ((features.loudness as { total?: number })?.total as number) ?? 0;
    mfccCols.push((features.mfcc as number[]) ?? []);
    chromaCols.push((features.chroma as number[]) ?? []);
    bandCols.push(computeBandEnergies(ampSpectrum, bandDefinitions, sampleRate, bufferSize));

    const [hz, clarity] = pitchDetector.findPitch(chunk, sampleRate);
    pitchClarity[f] = clarity;
    pitchHz[f] = clarity >= clarityThreshold ? hz : 0;
  }

  const mfcc = transpose(mfccCols);
  const chroma = transpose(chromaCols);
  const bandEnergies = transpose(bandCols);

  const onsets = pickOnsets(spectralFlux, t, onsetSensitivity);

  const summary = buildSummary(pcm.length / sampleRate, rms, energy, spectralCentroid, spectralFlux, chroma, pitchHz, pitchClarity, clarityThreshold);

  return {
    schemaVersion: 1,
    provenance: {
      fileHash: config.fileHash,
      decodedSampleRate: sampleRate,
      durationSeconds: pcm.length / sampleRate,
      bufferSize,
      hopSize,
    },
    summary,
    timeline: {
      hopSeconds: hopSize / sampleRate,
      frameCount,
      t,
      rms,
      energy,
      zcr,
      spectralCentroid,
      spectralFlux,
      spectralRolloff,
      spectralSpread,
      loudness,
      mfcc,
      chroma,
      bandEnergies,
      pitchHz,
      pitchClarity,
    },
    events: {
      bandDefinitions,
      onsets,
      beats: [], // filled in by the main-thread beat-detection merge step
    },
  };
}

/** Half-wave rectified sum of frame-to-frame amplitude-spectrum increases. */
function computeSpectralFlux(current: number[], previous: number[] | null): number {
  if (!previous) return 0;
  let flux = 0;
  const n = Math.min(current.length, previous.length);
  for (let i = 0; i < n; i++) {
    const diff = current[i] - previous[i];
    if (diff > 0) flux += diff;
  }
  return flux;
}

function transpose(cols: number[][]): Float32Array[] {
  if (cols.length === 0) return [];
  const rows = cols[0].length;
  const out: Float32Array[] = [];
  for (let r = 0; r < rows; r++) {
    const arr = new Float32Array(cols.length);
    for (let c = 0; c < cols.length; c++) arr[c] = cols[c][r] ?? 0;
    out.push(arr);
  }
  return out;
}

/** DIY onset detection: spectral-flux local peaks exceeding a rolling mean. */
function pickOnsets(flux: Float32Array, t: Float32Array, sensitivity: number): SoundEvent[] {
  const onsets: SoundEvent[] = [];
  const windowSize = 10;
  for (let i = 1; i < flux.length - 1; i++) {
    const lo = Math.max(0, i - windowSize);
    const hi = Math.min(flux.length, i + windowSize);
    let mean = 0;
    for (let j = lo; j < hi; j++) mean += flux[j];
    mean /= hi - lo;
    const isPeak = flux[i] > flux[i - 1] && flux[i] >= flux[i + 1];
    if (isPeak && flux[i] > mean * sensitivity && mean > 0) {
      onsets.push({ timeSeconds: t[i], strength: flux[i] / mean });
    }
  }
  return onsets;
}

function buildSummary(
  durationSeconds: number,
  rms: Float32Array,
  energy: Float32Array,
  spectralCentroid: Float32Array,
  spectralFlux: Float32Array,
  chroma: Float32Array[],
  pitchHz: Float32Array,
  pitchClarity: Float32Array,
  clarityThreshold: number,
): TrackSummary {
  const mean = (arr: Float32Array) => (arr.length ? sum(arr) / arr.length : 0);
  const dominantChroma = chroma.length
    ? chroma
        .map((band) => sum(band))
        .reduce((best, val, idx, arr) => (val > arr[best] ? idx : best), 0)
    : 0;

  let voiced = 0;
  let pitchSum = 0;
  for (let i = 0; i < pitchHz.length; i++) {
    if (pitchClarity[i] >= clarityThreshold) {
      voiced++;
      pitchSum += pitchHz[i];
    }
  }

  return {
    durationSeconds,
    bpm: null,
    bpmConfidence: 0,
    meanRms: mean(rms),
    meanEnergy: mean(energy),
    meanSpectralCentroid: mean(spectralCentroid),
    meanSpectralFlux: mean(spectralFlux),
    dominantChroma,
    voicedFraction: pitchHz.length ? voiced / pitchHz.length : 0,
    meanPitchHz: voiced > 0 ? q(pitchSum / voiced) : null,
  };
}

function sum(arr: Float32Array | number[]): number {
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i];
  return s;
}
