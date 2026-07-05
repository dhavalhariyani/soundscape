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
  id: "noise-field",
  version: 1,
  displayName: "Noise Field",
  contextKind: "2d",
  determinism: "bit-exact",
  supportsLive: true,
};

const LIVE_GRID = 160;

class NoiseFieldRenderer implements SoundscapeRenderer {
  readonly capabilities = CAPABILITIES;

  private mount: RendererMount | null = null;
  private base: ((x: number, y: number) => number) | null = null;
  private warp: ((x: number, y: number) => number) | null = null;
  private hue = 0;
  private scale = 3;
  private liveCanvas: HTMLCanvasElement | null = null;
  private liveCtx: CanvasRenderingContext2D | null = null;

  init(mount: RendererMount): void {
    this.mount = mount;
    this.base = mount.noise.createSimplex2D("base");
    this.warp = mount.noise.createSimplex2D("warp");
    this.hue = mount.rng.fork("color").range(0, 360);
    this.scale = 2 + (mount.dna.summary.meanSpectralCentroid / 400) % 6;
    // liveCanvas is created lazily in liveFrame() — see chladni.ts for why.
  }

  liveFrame(live: LiveFeatures, frameIndex: number): void {
    if (!this.mount) return;
    if (!this.liveCanvas || !this.liveCtx) {
      this.liveCanvas = createCanvas(LIVE_GRID, LIVE_GRID);
      this.liveCtx = get2DContext(this.liveCanvas);
    }
    paintNoise(this.liveCtx, LIVE_GRID, LIVE_GRID, this.base!, this.warp!, this.hue, this.scale * (1 + live.rms), frameIndex * 0.015);
    const { ctx, width, height } = this.mount;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.liveCanvas, 0, 0, width, height);
  }

  renderFrame(req: RenderFrameRequest): void {
    if (!this.mount) throw new Error("NoiseFieldRenderer.renderFrame called before init");
    if (req.frameIndex !== "final" && req.frameIndex !== 0) return; // static piece
    const { ctx, width, height } = this.mount;
    paintNoise(ctx, width, height, this.base!, this.warp!, this.hue, this.scale, 0);
  }

  dispose(): void {
    this.mount = null;
    this.base = null;
    this.warp = null;
    this.liveCanvas = null;
    this.liveCtx = null;
  }
}

/** Domain-warped simplex noise field — the warp octave perturbs the base sample point. */
function paintNoise(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  base: (x: number, y: number) => number,
  warp: (x: number, y: number) => number,
  hue: number,
  scale: number,
  phase: number,
): void {
  const image = ctx.createImageData(width, height);
  const data = image.data;

  for (let py = 0; py < height; py++) {
    const ny = py / height;
    for (let px = 0; px < width; px++) {
      const nx = px / width;

      const wx = nx * scale + warp(nx * scale * 0.5, ny * scale * 0.5 + phase) * 0.6;
      const wy = ny * scale + warp(ny * scale * 0.5 + 5.2, nx * scale * 0.5 + phase) * 0.6;
      const value = (base(wx, wy + phase) + 1) / 2; // [0,1]

      const [r, g, b] = hslToRgb((hue + value * 90) % 360, 65, 15 + value * 65);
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

export const noiseFieldRendererFactory: RendererFactory = {
  capabilities: CAPABILITIES,
  create: () => new NoiseFieldRenderer(),
};
