import { createCanvas, get2DContext } from "../render/canvasPool";
import type {
  LiveFeatures,
  RenderFrameRequest,
  RendererCapabilities,
  RendererFactory,
  RendererMount,
  SoundscapeRenderer,
} from "./contract";

const CAPABILITIES: RendererCapabilities = {
  id: "chladni",
  version: 1,
  displayName: "Chladni Pattern",
  contextKind: "2d",
  determinism: "bit-exact",
  supportsLive: true,
};

/** One term of the classic square-plate nodal-line equation. */
interface ChladniTerm {
  n: number;
  m: number;
  amplitude: number;
  hue: number;
}

const TERM_COUNT = 5;
const LIVE_GRID = 160; // low-res grid for live mode, blitted up — keeps rAF cheap

class ChladniRenderer implements SoundscapeRenderer {
  readonly capabilities = CAPABILITIES;

  private mount: RendererMount | null = null;
  private terms: ChladniTerm[] = [];
  private liveCanvas: HTMLCanvasElement | null = null;
  private liveCtx: CanvasRenderingContext2D | null = null;

  init(mount: RendererMount): void {
    this.mount = mount;
    this.terms = deriveTerms(mount);
    // liveCanvas is created lazily in liveFrame() — not every mount needs it
    // (e.g. a final-artwork/export render never calls liveFrame), and it
    // depends on document.createElement, which isn't available off-DOM.
  }

  liveFrame(live: LiveFeatures, frameIndex: number): void {
    if (!this.mount) return;
    if (!this.liveCanvas || !this.liveCtx) {
      this.liveCanvas = createCanvas(LIVE_GRID, LIVE_GRID);
      this.liveCtx = get2DContext(this.liveCanvas);
    }
    const wobble = 1 + live.rms * 3;
    const wobbleTerms = this.terms.map((t) => ({ ...t, amplitude: t.amplitude * wobble }));
    paintChladni(this.liveCtx, LIVE_GRID, LIVE_GRID, wobbleTerms, frameIndex * 0.02);
    const { ctx, width, height } = this.mount;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.liveCanvas, 0, 0, width, height);
  }

  renderFrame(req: RenderFrameRequest): void {
    if (!this.mount) throw new Error("ChladniRenderer.renderFrame called before init");
    if (req.frameIndex !== "final" && req.frameIndex !== 0) return; // static piece, nothing to step
    const { ctx, width, height } = this.mount;
    paintChladni(ctx, width, height, this.terms, 0);
  }

  dispose(): void {
    this.mount = null;
    this.terms = [];
    this.liveCanvas = null;
    this.liveCtx = null;
  }
}

/** Derives fixed nodal-line terms from the track's dominant chroma/pitch/band energies. */
function deriveTerms(mount: RendererMount): ChladniTerm[] {
  const termRng = mount.rng.fork("terms");
  const colorRng = mount.rng.fork("color");
  const { summary, timeline } = mount.dna;

  const baseN = 2 + (summary.dominantChroma % 6);
  const baseM = summary.meanPitchHz ? 2 + Math.round(summary.meanPitchHz / 220) % 6 : 3;

  return Array.from({ length: TERM_COUNT }, (_, i) => {
    const bandIdx = i % timeline.bandEnergies.length;
    const bandMean = meanOf(timeline.bandEnergies[bandIdx]);
    return {
      n: baseN + i + termRng.int(0, 2),
      m: baseM + termRng.int(0, 3),
      amplitude: 0.4 + bandMean * 3 + termRng.range(-0.1, 0.1),
      hue: colorRng.range(0, 360),
    };
  });
}

function meanOf(arr: Float32Array): number {
  if (!arr || arr.length === 0) return 0;
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i];
  return s / arr.length;
}

/** Evaluates the antisymmetric square-plate nodal equation and paints it as a sand pattern. */
function paintChladni(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  terms: ChladniTerm[],
  phase: number,
): void {
  const image = ctx.createImageData(width, height);
  const data = image.data;

  for (let py = 0; py < height; py++) {
    const ny = (py / height) * 2 - 1; // [-1, 1]
    for (let px = 0; px < width; px++) {
      const nx = (px / width) * 2 - 1;

      let value = 0;
      let hueAcc = 0;
      let weightAcc = 0;
      for (const term of terms) {
        const contribution =
          term.amplitude *
          (Math.cos(term.n * Math.PI * nx + phase) * Math.cos(term.m * Math.PI * ny) -
            Math.cos(term.m * Math.PI * nx) * Math.cos(term.n * Math.PI * ny + phase));
        value += contribution;
        hueAcc += term.hue * Math.abs(contribution);
        weightAcc += Math.abs(contribution);
      }

      const brightness = Math.max(0, 1 - Math.abs(value) * 1.3);
      const hue = weightAcc > 0 ? hueAcc / weightAcc : 0;
      const [r, g, b] = hslToRgb(hue, 55, 12 + brightness * 78);

      const idx = (py * width + px) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(image, 0, 0);
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  s /= 100;
  l /= 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

export const chladniRendererFactory: RendererFactory = {
  capabilities: CAPABILITIES,
  create: () => new ChladniRenderer(),
};
