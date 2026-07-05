import { guess } from "web-audio-beat-detector";
import { q } from "./quantize";
import type { SoundEvent, VisualDNA } from "./schema";

/**
 * web-audio-beat-detector needs a real AudioBuffer (it renders through an
 * OfflineAudioContext internally), so — unlike buildDNA — this runs on the
 * main thread, not in the analysis worker (which stays Web-Audio-free by
 * design). Called after buildDNA(), before the final quantizeDNA pass.
 */
export async function attachBeats(dna: VisualDNA, audioBuffer: AudioBuffer): Promise<VisualDNA> {
  try {
    const { bpm, offset } = await guess(audioBuffer);
    const beats = deriveBeatGrid(bpm, offset, dna.provenance.durationSeconds);
    return {
      ...dna,
      summary: { ...dna.summary, bpm: q(bpm), bpmConfidence: 1 },
      events: { ...dna.events, beats },
    };
  } catch {
    // Some tracks (ambient, no steady pulse) have no detectable tempo —
    // this is an expected outcome, not an error; leave bpm null.
    return dna;
  }
}

function deriveBeatGrid(bpm: number, offsetSeconds: number, durationSeconds: number): SoundEvent[] {
  const beats: SoundEvent[] = [];
  const period = 60 / bpm;
  for (let time = offsetSeconds; time < durationSeconds; time += period) {
    beats.push({ timeSeconds: q(time), strength: 1 });
  }
  return beats;
}
