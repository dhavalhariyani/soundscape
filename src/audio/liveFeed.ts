import type { LiveFeatures } from "../renderers/contract";

/**
 * AnalyserNode-driven cosmetic feed. Explicitly NOT part of the determinism
 * contract (see determinism rule 7) — this is the one place AnalyserNode is
 * allowed, and it must never feed the final-artwork pipeline.
 */
export interface LiveFeed {
  analyser: AnalyserNode;
  sample(): LiveFeatures;
}

export function createLiveFeed(audioContext: AudioContext, source: AudioNode): LiveFeed {
  const analyser = audioContext.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0.7;
  source.connect(analyser);

  const amplitude = new Float32Array(analyser.fftSize);
  const frequency = new Uint8Array(analyser.frequencyBinCount);

  return {
    analyser,
    sample(): LiveFeatures {
      analyser.getFloatTimeDomainData(amplitude);
      analyser.getByteFrequencyData(frequency);
      let sumSquares = 0;
      for (let i = 0; i < amplitude.length; i++) sumSquares += amplitude[i] * amplitude[i];
      const rms = Math.sqrt(sumSquares / amplitude.length);
      return { amplitude, frequency, rms };
    },
  };
}
