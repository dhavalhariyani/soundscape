import { createTransform, type Transform } from "./shared/transform";
import { createPalette, hsl, type Palette } from "./shared/palette";
import type {
  LiveFeatures,
  RenderFrameRequest,
  RendererCapabilities,
  RendererFactory,
  RendererMount,
  SoundscapeRenderer,
} from "./contract";

const CAPABILITIES: RendererCapabilities = {
  id: "line-art",
  version: 1,
  displayName: "Line Art",
  contextKind: "2d",
  determinism: "bit-exact",
  supportsLive: true,
};

const ROWS = 52;
const POINTS_PER_ROW = 160;
const MARGIN_X = 0.14;
const TOP_Y = 0.16;
const BOTTOM_Y = 0.86;
const MAX_RIDGE = 0.085; // tallest peak height in normalized space

/**
 * One continuous line. The track is cut into ROWS time slices, each drawn as
 * a ridge whose peaks are the audio's energy at that moment; rows connect
 * serpentine (left-to-right, then right-to-left) so the whole artwork is a
 * single unbroken stroke. Rows are drawn back-to-front with an opaque fill
 * below each ridge, so near ridges occlude far ones — the topographic /
 * "Unknown Pleasures" effect.
 */
interface Row {
  /** ridge heights, already smoothed + noise-textured, in normalized units */
  heights: Float32Array;
  baselineY: number;
}

class LineArtRenderer implements SoundscapeRenderer {
  readonly capabilities = CAPABILITIES;

  private mount: RendererMount | null = null;
  private transform: Transform | null = null;
  private palette: Palette | null = null;
  private rows: Row[] = [];

  // live-mode state: rolling energy history drawn as a scrolling ridge plot
  private liveHistory: number[] = [];

  init(mount: RendererMount): void {
    this.mount = mount;
    this.transform = createTransform(mount.width, mount.height);

    const baseHue = ((mount.dna.summary.dominantChroma / 12) * 360 + mount.rng.fork("hue").range(-15, 15) + 360) % 360;
    this.palette = createPalette(mount.rng.fork("color"), baseHue);
    this.rows = buildRows(mount);
    this.liveHistory = [];

    this.paintGround();
  }

  renderFrame(req: RenderFrameRequest): void {
    if (!this.mount) throw new Error("LineArtRenderer.renderFrame called before init");
    if (req.frameIndex !== "final" && req.frameIndex !== 0) return; // static piece
    this.paintGround();
    this.paintRows(this.rows);
  }

  liveFrame(live: LiveFeatures, _frameIndex: number): void {
    if (!this.mount) return;
    // Scrolling mountain range: newest energy enters at the bottom row.
    this.liveHistory.push(live.rms);
    const capacity = ROWS * 8;
    if (this.liveHistory.length > capacity) this.liveHistory.shift();

    const rows: Row[] = [];
    const perRow = 8;
    const rowCount = Math.min(ROWS, Math.floor(this.liveHistory.length / perRow));
    for (let r = 0; r < rowCount; r++) {
      const heights = new Float32Array(POINTS_PER_ROW);
      const slice = this.liveHistory.slice(r * perRow, (r + 1) * perRow);
      const level = slice.reduce((s, v) => s + v, 0) / Math.max(1, slice.length);
      for (let i = 0; i < POINTS_PER_ROW; i++) {
        heights[i] = ridgeShape(i / (POINTS_PER_ROW - 1)) * Math.min(1, level * 7) * MAX_RIDGE;
      }
      rows.push({ heights, baselineY: TOP_Y + (r / (ROWS - 1)) * (BOTTOM_Y - TOP_Y) });
    }
    this.paintGround();
    this.paintRows(rows);
  }

  dispose(): void {
    this.mount = null;
    this.transform = null;
    this.palette = null;
    this.rows = [];
    this.liveHistory = [];
  }

  // ----------------------------------------------------------------- drawing

  private paintGround(): void {
    const { ctx, width, height } = this.mount!;
    const palette = this.palette!;
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, palette.background);
    grad.addColorStop(1, palette.paper);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  }

  private paintRows(rows: Row[]): void {
    const { ctx } = this.mount!;
    const t = this.transform!;
    const palette = this.palette!;
    ctx.lineJoin = "round";

    // Back-to-front: fill below each ridge occludes the rows behind it.
    rows.forEach((row, r) => {
      const leftToRight = r % 2 === 0;
      ctx.beginPath();
      for (let i = 0; i < POINTS_PER_ROW; i++) {
        const idx = leftToRight ? i : POINTS_PER_ROW - 1 - i;
        const x = MARGIN_X + (idx / (POINTS_PER_ROW - 1)) * (1 - MARGIN_X * 2);
        const y = row.baselineY - row.heights[idx];
        if (i === 0) ctx.moveTo(t.x(x), t.y(y));
        else ctx.lineTo(t.x(x), t.y(y));
      }

      // Occlusion fill under the ridge, matched to the background gradient
      // at this row's depth so it reads as empty space, not a solid band.
      ctx.save();
      ctx.lineTo(t.x(leftToRight ? 1 - MARGIN_X : MARGIN_X), t.y(row.baselineY + 0.012));
      ctx.lineTo(t.x(leftToRight ? MARGIN_X : 1 - MARGIN_X), t.y(row.baselineY + 0.012));
      ctx.closePath();
      ctx.fillStyle = groundColorAt(palette, row.baselineY);
      ctx.fill();
      ctx.restore();

      // The line itself, bright over the fill.
      ctx.beginPath();
      for (let i = 0; i < POINTS_PER_ROW; i++) {
        const idx = leftToRight ? i : POINTS_PER_ROW - 1 - i;
        const x = MARGIN_X + (idx / (POINTS_PER_ROW - 1)) * (1 - MARGIN_X * 2);
        const y = row.baselineY - row.heights[idx];
        if (i === 0) ctx.moveTo(t.x(x), t.y(y));
        else ctx.lineTo(t.x(x), t.y(y));
      }
      ctx.strokeStyle = hsl(0, 0, 100, 0.85);
      ctx.lineWidth = Math.max(0.7, t.len(0.0012));
      ctx.stroke();

      // Serpentine connector to the next row keeps it ONE continuous line.
      if (r < rows.length - 1) {
        const endX = leftToRight ? 1 - MARGIN_X : MARGIN_X;
        ctx.beginPath();
        ctx.moveTo(t.x(endX), t.y(row.baselineY - row.heights[leftToRight ? POINTS_PER_ROW - 1 : 0]));
        ctx.lineTo(t.x(endX), t.y(rows[r + 1].baselineY - rows[r + 1].heights[leftToRight ? POINTS_PER_ROW - 1 : 0]));
        ctx.strokeStyle = hsl(0, 0, 100, 0.3);
        ctx.lineWidth = Math.max(0.5, t.len(0.0008));
        ctx.stroke();
      }
    });
  }
}

/** Interpolates the vertical background gradient color at a normalized y. */
function groundColorAt(palette: Palette, y: number): string {
  // paintGround runs background (top) -> paper (bottom); both are dark
  // hsl() strings from the palette. Rather than parse them, sample the two
  // stops' known construction: background = hsl(h,30,5), paper = hsl(h,26,9).
  void palette;
  const l = 5 + (9 - 5) * y;
  const match = /hsla\(([-\d.]+),/.exec(palette.background);
  const h = match ? Number(match[1]) : 0;
  return `hsl(${h}, 28%, ${l}%)`;
}

/** Center-weighted envelope so ridges peak mid-row and pin to zero at the edges. */
function ridgeShape(x01: number): number {
  const d = Math.abs(x01 - 0.5) * 2; // 0 center, 1 edge
  return Math.pow(Math.max(0, 1 - d * d), 1.5);
}

/**
 * Cuts the timeline into ROWS slices; each row's ridge is the energy within
 * its slice, center-weighted, lightly smoothed, with fine seeded texture so
 * flat sections still shimmer. Row order = time order, top (start) to
 * bottom (end).
 */
function buildRows(mount: RendererMount): Row[] {
  const { dna, rng } = mount;
  const { frameCount, energy, rms } = dna.timeline;
  const noise = mount.noise.createSimplex2D("texture");
  const jitterRng = rng.fork("jitter");

  const rows: Row[] = [];
  for (let r = 0; r < ROWS; r++) {
    const heights = new Float32Array(POINTS_PER_ROW);
    const sliceStart = frameCount > 0 ? Math.floor((r / ROWS) * frameCount) : 0;
    const sliceEnd = frameCount > 0 ? Math.max(sliceStart + 1, Math.floor(((r + 1) / ROWS) * frameCount)) : 1;
    const rowJitter = jitterRng.range(0.85, 1.15);

    for (let i = 0; i < POINTS_PER_ROW; i++) {
      const x01 = i / (POINTS_PER_ROW - 1);
      let level = 0;
      if (frameCount > 0) {
        const hop = Math.min(frameCount - 1, sliceStart + Math.floor(x01 * (sliceEnd - sliceStart)));
        level = Math.min(1, (energy[hop] * 2 + rms[hop] * 3) * 1.4);
      }
      const texture = (noise(x01 * 7, r * 0.6) + 1) / 2; // deterministic shimmer
      heights[i] = ridgeShape(x01) * (level * 0.85 + texture * 0.15) * MAX_RIDGE * rowJitter;
    }

    // Two-pass box smooth keeps peaks organic instead of jagged.
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 1; i < POINTS_PER_ROW - 1; i++) {
        heights[i] = (heights[i - 1] + heights[i] * 2 + heights[i + 1]) / 4;
      }
    }

    rows.push({ heights, baselineY: TOP_Y + (r / (ROWS - 1)) * (BOTTOM_Y - TOP_Y) });
  }
  return rows;
}

export const lineArtRendererFactory: RendererFactory = {
  capabilities: CAPABILITIES,
  create: () => new LineArtRenderer(),
};
