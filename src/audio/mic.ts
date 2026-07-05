import { createLiveFeed, type LiveFeed } from "./liveFeed";

export interface MicSession {
  audioContext: AudioContext;
  liveFeed: LiveFeed;
  /** Stops recording and returns the captured audio as raw bytes, ready for analyzeFileBytes(). */
  stop(): Promise<ArrayBuffer>;
}

/**
 * Starts instant cosmetic live feedback (AnalyserNode) while MediaRecorder
 * buffers the raw stream in the background. There is no attempt to derive a
 * final artwork from accumulated live frames — per the determinism contract,
 * the true final artwork only exists once recording stops and the captured
 * audio flows through the same decode -> worker -> VisualDNA pipeline as a
 * file upload (see dna/analyzeFile.ts).
 */
export async function startMicSession(): Promise<MicSession> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const audioContext = new AudioContext();
  const source = audioContext.createMediaStreamSource(stream);
  const liveFeed = createLiveFeed(audioContext, source);

  const mimeType = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "";
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  const chunks: Blob[] = [];
  recorder.addEventListener("dataavailable", (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  });
  recorder.start();

  return {
    audioContext,
    liveFeed,
    stop(): Promise<ArrayBuffer> {
      return new Promise((resolve, reject) => {
        recorder.addEventListener("stop", async () => {
          stream.getTracks().forEach((track) => track.stop());
          await audioContext.close();
          try {
            const blob = new Blob(chunks, { type: recorder.mimeType });
            resolve(await blob.arrayBuffer());
          } catch (err) {
            reject(err as Error);
          }
        });
        recorder.stop();
      });
    },
  };
}
