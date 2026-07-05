/**
 * Deterministic synthetic PCM signal — used by the ?debug=1 renderer harness
 * and by tests, so neither depends on a real audio file or browser decoder.
 * A mix of two tones plus a small deterministic noise floor gives
 * Meyda/pitchy non-trivial, reproducible signal to chew on.
 */
export function syntheticPCM(durationSeconds = 3, sampleRate = 44100): Float32Array {
  const length = Math.floor(durationSeconds * sampleRate);
  const pcm = new Float32Array(length);
  let state = 42;
  const rand = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  for (let i = 0; i < length; i++) {
    const time = i / sampleRate;
    const tone = 0.5 * Math.sin(2 * Math.PI * 220 * time) + 0.3 * Math.sin(2 * Math.PI * 440 * time);
    const noise = (rand() - 0.5) * 0.05;
    pcm[i] = tone * 0.6 + noise;
  }
  return pcm;
}
