import { createNoiseFieldFactory } from "../determinism/noise";
import { SeededRng } from "../determinism/prng";
import { deriveSeed } from "../determinism/seed";
import { buildDNA } from "../dna/buildDNA";
import { quantizeDNA } from "../dna/quantize";
import { syntheticPCM } from "../dna/syntheticFixture";
import { listRenderers } from "../renderers/registry";

const THUMB_SIZE = 320;

/**
 * ?debug=1 harness: renders every registered renderer against one fixed
 * synthetic fixture + seed, side by side, for a fast "does it still look
 * right" check after refactors — see plan verification section.
 */
export function mountDebugHarness(root: HTMLElement): void {
  const dna = quantizeDNA(buildDNA(syntheticPCM(3), { fileHash: "debug-fixture", sampleRate: 44100 }));

  root.innerHTML = `<h1>Renderer debug harness</h1><div id="grid" style="display:flex;flex-wrap:wrap;gap:16px;"></div>`;
  const grid = root.querySelector<HTMLDivElement>("#grid")!;

  for (const factory of listRenderers()) {
    const wrapper = document.createElement("div");
    const label = document.createElement("p");
    label.textContent = factory.capabilities.displayName;
    const canvas = document.createElement("canvas");
    canvas.width = THUMB_SIZE;
    canvas.height = THUMB_SIZE;

    const seed = deriveSeed(dna.provenance.fileHash, factory.capabilities.id, factory.capabilities.version, "debug");
    const rng = new SeededRng(seed);
    const ctx = canvas.getContext("2d")!;
    const renderer = factory.create();
    renderer.init({ ctx, width: THUMB_SIZE, height: THUMB_SIZE, rng, noise: createNoiseFieldFactory(rng), dna });
    renderer.renderFrame({ frameIndex: "final" });
    renderer.dispose();

    wrapper.appendChild(canvas);
    wrapper.appendChild(label);
    grid.appendChild(wrapper);
  }
}
