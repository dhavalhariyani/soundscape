import { buildDNA, type BuildDNAConfig } from "../dna/buildDNA";
import type { RpcRequest, RpcResponse } from "../utils/rpc";
import type { VisualDNA } from "../dna/schema";

export interface AnalysisRequest {
  pcm: ArrayBuffer;
  config: BuildDNAConfig;
}

self.addEventListener("message", (event: MessageEvent<RpcRequest<AnalysisRequest>>) => {
  const { id, payload } = event.data;
  try {
    const pcm = new Float32Array(payload.pcm);
    const dna = buildDNA(pcm, payload.config);
    const response: RpcResponse<VisualDNA> = { id, result: dna };
    self.postMessage(response, { transfer: collectTransferables(dna) });
  } catch (err) {
    const response: RpcResponse<VisualDNA> = { id, error: (err as Error).message };
    self.postMessage(response);
  }
});

/** Transfers the large flat timeline arrays; small/nested arrays structured-clone. */
function collectTransferables(dna: VisualDNA): Transferable[] {
  const t = dna.timeline;
  return [
    t.t.buffer,
    t.rms.buffer,
    t.energy.buffer,
    t.zcr.buffer,
    t.spectralCentroid.buffer,
    t.spectralFlux.buffer,
    t.spectralRolloff.buffer,
    t.spectralSpread.buffer,
    t.loudness.buffer,
    t.pitchHz.buffer,
    t.pitchClarity.buffer,
  ];
}
