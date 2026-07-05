import { decodeAudio, toMonoPCM } from "../audio/decode";
import { hashFileBytes } from "../audio/hash";
import { createRpcClient } from "../utils/rpc";
import { attachBeats } from "./attachBeats";
import type { BuildDNAConfig } from "./buildDNA";
import { quantizeDNA } from "./quantize";
import type { VisualDNA } from "./schema";

export interface AnalyzeResult {
  dna: VisualDNA;
  audioBuffer: AudioBuffer;
}

/**
 * Shared entry point for both the file-upload and (post-recording) mic
 * paths — both converge here, on raw bytes, and produce an identical
 * deterministic VisualDNA. The worker call is stateless per invocation, so
 * a fresh worker+client pair is created per analysis; fine for this app's
 * one-track-at-a-time usage.
 */
export async function analyzeFileBytes(bytes: ArrayBuffer, onProgress?: (fraction: number) => void): Promise<AnalyzeResult> {
  onProgress?.(0);
  const fileHash = await hashFileBytes(bytes);
  const audioBuffer = await decodeAudio(bytes);
  const pcm = toMonoPCM(audioBuffer);
  onProgress?.(0.2);

  const worker = new Worker(new URL("../workers/analysis.worker.ts", import.meta.url), { type: "module" });
  try {
    const call = createRpcClient<{ pcm: ArrayBuffer; config: BuildDNAConfig }, VisualDNA>(worker);
    const pcmCopy = pcm.slice(); // keep the original PCM usable after transfer
    const partialDNA = await call(
      { pcm: pcmCopy.buffer, config: { fileHash, sampleRate: audioBuffer.sampleRate } },
      [pcmCopy.buffer],
    );
    onProgress?.(0.7);

    const withBeats = await attachBeats(partialDNA, audioBuffer);
    onProgress?.(0.95);

    const dna = quantizeDNA(withBeats);
    onProgress?.(1);
    return { dna, audioBuffer };
  } finally {
    worker.terminate();
  }
}
