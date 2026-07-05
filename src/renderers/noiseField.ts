import { createCanvas, get2DContext } from "../render/canvasPool";
import { createPalette, hueFromChroma, hslToRgb, lerpHue, lerpRgb, type Palette } from "./shared/palette";
import type {
  LiveFeatures,
  RenderFrameRequest,
  RendererCapabilities,
  RendererFactory,
  RendererMount,
  SoundscapeRenderer,
} from "./contract";

const CAPABILITIES: RendererCapabilities = {
  id: "noise-field",
  version: 2,
  displayName: "Noise Field",
  contextKind: "2d",
  determinism: "bit-exact",
  supportsLive: true,
};

const LIVE_GRID = 160;
const BAND_COUNT = 6; // fewer, wider bands read as marble/topography, not TV static

class NoiseFieldRenderer implements SoundscapeRenderer {
  readonly capabilities = CAPABILITIES;

  private mount: RendererMount | null = null;
  private base: ((x: number, y: number) => number) | null = null;
  private warp: ((x: number, y: number) => number) | null = null;
  private palette: Palette | null = null;
  private scale = 3;
  private liveCanvas: HTMLCanvasElement | null = null;
  private liveCtx: CanvasRenderingContext2D | null = null;

  init(mount: RendererMount): void {
    this.mount = mount;
    this.base = mount.noise.createSimplex2D("base");
    this.warp = mount.noise.createSimplex2D("warp");
    const baseHue = hueFromChroma(mount.dna.summary.dominantChroma) + mount.rng.fork("hue").range(-15, 15);
    this.palette = createPalette(mount.rng.fork("color"), baseHue);
    this.scale = 2 + (mount.dna.summary.meanSpectralCentroid / 400) % 6;
    // liveCanvas is created lazily in liveFrame() — see chladni.ts for why.
  }

  liveFrame(live: LiveFeatures, frameIndex: number): void {
    if (!this.mount) return;
    if (!this.liveCanvas || !this.liveCtx) {
      this.liveCanvas = createCanvas(LIVE_GRID, LIVE_GRID);
      this.liveCtx = get2DContext(this.liveCanvas);
    }
    paintNoise(
      this.liveCtx,
      LIVE_GRID,
      LIVE_GRID,
      this.base!,
      this.warp!,
      this.palette!,
      this.scale * (1 + live.rms),
      frameIndex * 0.015,
    );
    const { ctx, width, height } = this.mount;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.liveCanvas, 0, 0, width, height);
  }

  renderFrame(req: RenderFrameRequest): void {
    if (!this.mount) throw new Error("NoiseFieldRenderer.renderFrame called before init");
    if (req.frameIndex !== "final" && req.frameIndex !== 0) return; // static piece
    const { ctx, width, height } = this.mount;
    paintNoise(ctx, width, height, this.base!, this.warp!, this.palette!, this.scale, 0);
  }

  dispose(): void {
    this.mount = null;
    this.base = null;
    this.warp = null;
    this.palette = null;
    this.liveCanvas = null;
    this.liveCtx = null;
  }
}

/**
 * Domain-warped simplex noise field, quantized into a handful of wide bands
 * (marble/topographic look) instead of a smooth continuous hue rotation
 * (which reads as colorful static). A thin contour line is drawn at each
 * band boundary for structure, in the palette's warm ink tone.
 */
function paintNoise(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  base: (x: number, y: number) => number,
  warp: (x: number, y: number) => number,
  palette: Palette,
  scale: number,
  phase: number,
): void {
  const image = ctx.createImageData(width, height);
  const data = image.data;
  const values = new Float32Array(width * height);
  const inkRgb = hslToRgb(palette.hues[0] + 42, 35, 88);

  for (let py = 0; py < height; py++) {
    const ny = py / height;
    for (let px = 0; px < width; px++) {
      const nx = px / width;
      const wx = nx * scale + warp(nx * scale * 0.5, ny * scale * 0.5 + phase) * 0.6;
      const wy = ny * scale + warp(ny * scale * 0.5 + 5.2, nx * scale * 0.5 + phase) * 0.6;
      values[py * width + px] = (base(wx, wy + phase) + 1) / 2; // [0,1]
    }
  }

  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const value = values[py * width + px];
      const banded = Math.floor(value * BAND_COUNT) / BAND_COUNT;
      const withinBand = value * BAND_COUNT - Math.floor(value * BAND_COUNT); // [0,1) position inside its band

      const hue = lerpHue(palette.hues[0], palette.hues[1], banded);
      const lightness = 14 + banded * 62;
      let [r, g, b] = hslToRgb(hue, 58, lightness);

      // Thin bright contour at each band edge — the "topographic map" line work.
      const edgeDist = Math.min(withinBand, 1 - withinBand);
      if (edgeDist < 0.035) {
        const t = 1 - edgeDist / 0.035;
        [r, g, b] = lerpRgb([r, g, b], inkRgb, t * 0.7);
      }

      const idx = (py * width + px) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(image, 0, 0);
}

export const noiseFieldRendererFactory: RendererFactory = {
  capabilities: CAPABILITIES,
  create: () => new NoiseFieldRenderer(),
};
