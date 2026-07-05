import { Delaunay } from "d3-delaunay";
import { createTransform, type Transform } from "./shared/transform";
import { createPalette, hueFromChroma, hsl, lerpHue, type Palette } from "./shared/palette";
import type {
  LiveFeatures,
  RenderFrameRequest,
  RendererCapabilities,
  RendererFactory,
  RendererMount,
  SoundscapeRenderer,
} from "./contract";

const CAPABILITIES: RendererCapabilities = {
  id: "voronoi",
  version: 2,
  displayName: "Voronoi",
  contextKind: "2d",
  determinism: "bit-exact",
  supportsLive: true,
};

const FALLBACK_POINT_COUNT = 48;

interface Cell {
  center: [number, number];
  polygon: [number, number][] | null;
  hue: number;
  lightness: number;
}

class VoronoiRenderer implements SoundscapeRenderer {
  readonly capabilities = CAPABILITIES;

  private mount: RendererMount | null = null;
  private transform: Transform | null = null;
  private cells: Cell[] = [];
  private palette: Palette | null = null;

  init(mount: RendererMount): void {
    this.mount = mount;
    this.transform = createTransform(mount.width, mount.height);
    const baseHue = hueFromChroma(mount.dna.summary.dominantChroma) + mount.rng.fork("hue").range(-15, 15);
    this.palette = createPalette(mount.rng.fork("color"), baseHue);
    this.cells = buildCells(mount, this.palette);
  }

  liveFrame(live: LiveFeatures): void {
    // Cosmetic: reuses the precomputed diagram (event-seeded, so already
    // deterministic per track) but modulates brightness with live energy.
    this.paint(0.85 + live.rms * 0.6);
  }

  renderFrame(req: RenderFrameRequest): void {
    if (!this.mount) throw new Error("VoronoiRenderer.renderFrame called before init");
    if (req.frameIndex !== "final" && req.frameIndex !== 0) return; // static piece
    this.paint(1);
  }

  dispose(): void {
    this.mount = null;
    this.transform = null;
    this.cells = [];
    this.palette = null;
  }

  private paint(lightnessScale: number): void {
    const { ctx, width, height } = this.mount!;
    const t = this.transform!;
    const palette = this.palette!;

    const bg = ctx.createRadialGradient(width / 2, height / 2, 0, width / 2, height / 2, Math.max(width, height) * 0.75);
    bg.addColorStop(0, palette.paper);
    bg.addColorStop(1, palette.background);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    for (const cell of this.cells) {
      if (!cell.polygon || cell.polygon.length === 0) continue;
      ctx.beginPath();
      ctx.moveTo(t.x(cell.polygon[0][0]), t.y(cell.polygon[0][1]));
      for (let i = 1; i < cell.polygon.length; i++) {
        ctx.lineTo(t.x(cell.polygon[i][0]), t.y(cell.polygon[i][1]));
      }
      ctx.closePath();

      // A soft per-cell gradient toward its own center gives each facet a
      // sense of depth, like light catching a cut gem, instead of flat fill.
      const cx = t.x(cell.center[0]);
      const cy = t.y(cell.center[1]);
      const r = Math.max(t.len(0.02), t.len(0.28));
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      const lightness = Math.min(88, cell.lightness * lightnessScale);
      grad.addColorStop(0, hsl(cell.hue, 62, Math.min(92, lightness + 14)));
      grad.addColorStop(1, hsl(cell.hue, 55, lightness * 0.72));
      ctx.fillStyle = grad;
      ctx.fill();

      ctx.strokeStyle = hsl(palette.hues[0], 30, 4, 0.55);
      ctx.lineWidth = Math.max(0.5, t.len(0.0015));
      ctx.stroke();
    }

    // Faint edge vignette to seat the mosaic like a framed piece.
    const vignette = ctx.createRadialGradient(
      width / 2,
      height / 2,
      Math.max(width, height) * 0.4,
      width / 2,
      height / 2,
      Math.max(width, height) * 0.75,
    );
    vignette.addColorStop(0, "rgba(0,0,0,0)");
    vignette.addColorStop(1, "rgba(0,0,0,0.35)");
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, width, height);
  }
}

/** Seeds Voronoi points from onset/beat events (time -> x); falls back to a scattered set for silent/ambient tracks with no detected events. */
function buildCells(mount: RendererMount, palette: Palette): Cell[] {
  const { dna, rng } = mount;
  const duration = dna.provenance.durationSeconds || 1;
  const events = [...dna.events.onsets, ...dna.events.beats];
  const scatterRng = rng.fork("scatter");
  const colorRng = rng.fork("color-mix");

  const points: [number, number][] =
    events.length >= 6
      ? events.map((e) => [
          Math.min(0.999, Math.max(0.001, e.timeSeconds / duration)),
          scatterRng.range(0.05, 0.95),
        ])
      : Array.from({ length: FALLBACK_POINT_COUNT }, () => [scatterRng.float(), scatterRng.float()]);

  const delaunay = Delaunay.from(points);
  const voronoi = delaunay.voronoi([0, 0, 1, 1]);

  return points.map((point, i) => {
    const hopIndex = Math.min(
      dna.timeline.frameCount - 1,
      Math.max(0, Math.round(point[0] * (dna.timeline.frameCount - 1))),
    );
    const centroid = dna.timeline.frameCount > 0 ? dna.timeline.spectralCentroid[hopIndex] : 0;
    const polygonRaw = voronoi.cellPolygon(i);
    // Walk between the palette's harmonious hues (by spectral centroid) rather
    // than a raw hue-from-frequency mapping — keeps every cell within the
    // same considered color scheme instead of drifting through the full wheel.
    const mixT = ((centroid % 300) / 300 + colorRng.range(-0.05, 0.05) + 1) % 1;
    const hue = lerpHue(palette.hues[i % palette.hues.length], palette.hues[(i + 1) % palette.hues.length], mixT);
    return {
      center: point,
      polygon: polygonRaw ? (Array.from(polygonRaw) as [number, number][]) : null,
      hue,
      lightness: 30 + colorRng.range(0, 26),
    };
  });
}

export const voronoiRendererFactory: RendererFactory = {
  capabilities: CAPABILITIES,
  create: () => new VoronoiRenderer(),
};
