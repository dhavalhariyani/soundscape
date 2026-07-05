import type { BandDefinition } from "./schema";

/** Generic log-spaced N-band decomposition — no hardcoded "bass/treble" semantics. */
export function defaultBandDefinitions(count = 6, loHz = 20, hiHz = 20000): BandDefinition[] {
  const bands: BandDefinition[] = [];
  const logLo = Math.log10(loHz);
  const logHi = Math.log10(hiHz);
  for (let i = 0; i < count; i++) {
    const lo = Math.pow(10, logLo + ((logHi - logLo) * i) / count);
    const hi = Math.pow(10, logLo + ((logHi - logLo) * (i + 1)) / count);
    bands.push({ id: `band${i}`, loHz: lo, hiHz: hi });
  }
  return bands;
}

/** Sums FFT bin amplitudes into each band for one frame's amplitude spectrum. */
export function computeBandEnergies(
  amplitudeSpectrum: Float32Array | number[],
  bands: BandDefinition[],
  sampleRate: number,
  bufferSize: number,
): number[] {
  const binHz = sampleRate / bufferSize;
  const energies = new Array(bands.length).fill(0);
  for (let bin = 0; bin < amplitudeSpectrum.length; bin++) {
    const freq = bin * binHz;
    const amp = amplitudeSpectrum[bin];
    for (let b = 0; b < bands.length; b++) {
      if (freq >= bands[b].loHz && freq < bands[b].hiHz) {
        energies[b] += amp;
        break;
      }
    }
  }
  return energies;
}
