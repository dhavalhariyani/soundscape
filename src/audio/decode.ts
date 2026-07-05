/** Pinned decode sample rate — reduces cross-browser decoder drift (determinism rule 2). */
export const PINNED_SAMPLE_RATE = 44100;

/**
 * Decodes raw file/blob bytes into an AudioBuffer at a pinned sample rate.
 * Browser-only (uses OfflineAudioContext) — not unit-testable in Node.
 */
export async function decodeAudio(bytes: ArrayBuffer): Promise<AudioBuffer> {
  // decodeAudioData decodes at the context's sampleRate independent of the
  // context's render length, so a minimal placeholder length is fine here —
  // this context is never used for rendering, only for decodeAudioData.
  const offlineCtx = new OfflineAudioContext(1, 1, PINNED_SAMPLE_RATE);
  // decodeAudioData detaches its input buffer in some engines; give it a copy.
  return offlineCtx.decodeAudioData(bytes.slice(0));
}

/** Mixes an AudioBuffer down to a single mono Float32Array channel. */
export function toMonoPCM(buffer: AudioBuffer): Float32Array {
  if (buffer.numberOfChannels === 1) return buffer.getChannelData(0);
  const length = buffer.length;
  const mono = new Float32Array(length);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) mono[i] += data[i] / buffer.numberOfChannels;
  }
  return mono;
}
