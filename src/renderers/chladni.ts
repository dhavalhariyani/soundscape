import { createCanvas, get2DContext } from "../render/canvasPool";
import { createPalette, hueFromChroma, hslToRgb, lerpRgb, type Palette } from "./shared/palette";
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
  version: 3,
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
}

const TERM_COUNT = 7;
const LIVE_GRID = 160; // low-res grid for live mode, blitted up — keeps rAF cheap

class ChladniRenderer implements SoundscapeRenderer {
  readonly capabilities = CAPABILITIES;

  private mount: RendererMount | null = null;
  private terms: ChladniTerm[] = [];
  private palette: Palette | null = null;
  private liveCanvas: HTMLCanvasElement | null = null;
  private liveCtx: CanvasRenderingContext2D | null = null;

  init(mount: RendererMount): void {
    this.mount = mount;
    this.terms = deriveTerms(mount);
    const baseHue = hueFromChroma(mount.dna.summary.dominantChroma) + mount.rng.fork("hue").range(-15, 15);
    this.palette = createPalette(mount.rng.fork("color"), baseHue);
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
    paintChladni(this.liveCtx, LIVE_GRID, LIVE_GRID, wobbleTerms, this.palette!, frameIndex * 0.02);
    const { ctx, width, height } = this.mount;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.liveCanvas, 0, 0, width, height);
  }

  renderFrame(req: RenderFrameRequest): void {
    if (!this.mount) throw new Error("ChladniRenderer.renderFrame called before init");
    if (req.frameIndex !== "final" && req.frameIndex !== 0) return; // static piece, nothing to step
    const { ctx, width, height } = this.mount;
    paintChladni(ctx, width, height, this.terms, this.palette!, 0);
  }

  dispose(): void {
    this.mount = null;
    this.terms = [];
    this.palette = null;
    this.liveCanvas = null;
    this.liveCtx = null;
  }
}

/** Derives fixed nodal-line terms from the track's dominant chroma/pitch/band energies. */
function deriveTerms(mount: RendererMount): ChladniTerm[] {
  const termRng = mount.rng.fork("terms");
  const { summary, timeline } = mount.dna;

  const baseN = 2 + (summary.dominantChroma % 6);
  const baseM = summary.meanPitchHz ? 2 + Math.round(summary.meanPitchHz / 220) % 6 : 3;

  return Array.from({ length: TERM_COUNT }, (_, i) => {
    const bandIdx = i % timeline.bandEnergies.length;
    const bandMean = meanOf(timeline.bandEnergies[bandIdx]);
    return {
      // Spreading n across a wider range per term (2x the index) mixes
      // higher and lower spatial frequencies into the same superposition,
      // which is what produces an intricate multi-cell figure instead of
      // one simple mode dominating into a plain X or grid.
      n: baseN + i * 2 + termRng.int(0, 2),
      m: baseM + termRng.int(0, 5),
      amplitude: 0.4 + bandMean * 3 + termRng.range(-0.1, 0.1),
    };
  });
}

function meanOf(arr: Float32Array): number {
  if (!arr || arr.length === 0) return 0;
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i];
  return s / arr.length;
}

const PLATE_RGB_CACHE = new Map<string, [number, number, number]>();
function plateRgb(hex: string): [number, number, number] {
  let cached = PLATE_RGB_CACHE.get(hex);
  if (cached) return cached;
  const m = hex.match(/hsla?\(([-\d.]+),\s*([\d.]+)%,\s*([\d.]+)%/);
  cached = m ? hslToRgb(Number(m[1]), Number(m[2]), Number(m[3])) : [10, 10, 12];
  PLATE_RGB_CACHE.set(hex, cached);
  return cached;
}

/**
 * Evaluates the antisymmetric square-plate nodal equation and paints it as a
 * real sand-pattern figure: a dark plate lit from below (radial gradient
 * derived from the palette), with fine bright grain concentrated tightly
 * along the nodal lines — the sharp falloff (^4) is what makes it read as
 * fine sand rather than a smooth colored gradient.
 */
function paintChladni(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  terms: ChladniTerm[],
  palette: Palette,
  phase: number,
): void {
  const image = ctx.createImageData(width, height);
  const data = image.data;
  const plateEdge = plateRgb(palette.background);
  const plateCenter = plateRgb(palette.paper);
  const grain = hslToRgb(palette.hues[0], 25, 92); // sand catches light near-white, faintly tinted

  const cx = width / 2;
  const cy = height / 2;
  const maxR = Math.sqrt(cx * cx + cy * cy);

  for (let py = 0; py < height; py++) {
    const ny = (py / height) * 2 - 1; // [-1, 1]
    for (let px = 0; px < width; px++) {
      const nx = (px / width) * 2 - 1;

      let value = 0;
      for (const term of terms) {
        value +=
          term.amplitude *
          (Math.cos(term.n * Math.PI * nx + phase) * Math.cos(term.m * Math.PI * ny) -
            Math.cos(term.m * Math.PI * nx) * Math.cos(term.n * Math.PI * ny + phase));
      }

      // Sharp falloff around the nodal line (value ~ 0) concentrates grain
      // into thin bright figures instead of a broad smooth gradient.
      const closeness = Math.max(0, 1 - Math.abs(value) * 1.5);
      const g = Math.pow(closeness, 4);

      // A faint, deterministic dust scatter everywhere (not just at nodal
      // lines) — real settled sand is never perfectly binary. Pure function
      // of pixel position, so it stays bit-exact across renders.
      const dustRaw = Math.sin(px * 12.9898 + py * 78.233) * 43758.5453;
      const dust = (dustRaw - Math.floor(dustRaw)) > 0.975 ? 0.12 : 0;

      const dist = Math.sqrt((px - cx) * (px - cx) + (py - cy) * (py - cy)) / maxR;
      const plate = lerpRgb(plateCenter, plateEdge, Math.min(1, dist * 1.15));
      const [rr, gg, bb] = lerpRgb(plate, grain, Math.min(1, g + dust));

      const idx = (py * width + px) * 4;
      data[idx] = rr;
      data[idx + 1] = gg;
      data[idx + 2] = bb;
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(image, 0, 0);
}

export const chladniRendererFactory: RendererFactory = {
  capabilities: CAPABILITIES,
  create: () => new ChladniRenderer(),
};
