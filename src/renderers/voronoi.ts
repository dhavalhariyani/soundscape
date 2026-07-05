import { Delaunay } from "d3-delaunay";
import { createTransform, type Transform } from "./shared/transform";
import { hsl } from "./shared/palette";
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
  version: 1,
  displayName: "Voronoi",
  contextKind: "2d",
  determinism: "bit-exact",
  supportsLive: true,
};

const FALLBACK_POINT_COUNT = 48;

interface Cell {
  polygon: [number, number][] | null;
  hue: number;
  lightness: number;
}

class VoronoiRenderer implements SoundscapeRenderer {
  readonly capabilities = CAPABILITIES;

  private mount: RendererMount | null = null;
  private transform: Transform | null = null;
  private cells: Cell[] = [];

  init(mount: RendererMount): void {
    this.mount = mount;
    this.transform = createTransform(mount.width, mount.height);
    this.cells = buildCells(mount);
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
  }

  private paint(lightnessScale: number): void {
    const { ctx, width, height } = this.mount!;
    const t = this.transform!;
    ctx.fillStyle = "#0a0a0e";
    ctx.fillRect(0, 0, width, height);

    for (const cell of this.cells) {
      if (!cell.polygon || cell.polygon.length === 0) continue;
      ctx.beginPath();
      ctx.moveTo(t.x(cell.polygon[0][0]), t.y(cell.polygon[0][1]));
      for (let i = 1; i < cell.polygon.length; i++) {
        ctx.lineTo(t.x(cell.polygon[i][0]), t.y(cell.polygon[i][1]));
      }
      ctx.closePath();
      ctx.fillStyle = hsl(cell.hue, 55, Math.min(85, cell.lightness * lightnessScale));
      ctx.fill();
      ctx.strokeStyle = "rgba(0,0,0,0.35)";
      ctx.lineWidth = Math.max(0.5, t.len(0.0015));
      ctx.stroke();
    }
  }
}

/** Seeds Voronoi points from onset/beat events (time -> x); falls back to a scattered set for silent/ambient tracks with no detected events. */
function buildCells(mount: RendererMount): Cell[] {
  const { dna, rng } = mount;
  const duration = dna.provenance.durationSeconds || 1;
  const events = [...dna.events.onsets, ...dna.events.beats];
  const scatterRng = rng.fork("scatter");
  const colorRng = rng.fork("color");

  const points: [number, number][] =
    events.length >= 6
      ? events.map((e) => [
          Math.min(0.999, Math.max(0.001, e.timeSeconds / duration)),
          scatterRng.range(0.05, 0.95),
        ])
      : Array.from({ length: FALLBACK_POINT_COUNT }, () => [scatterRng.float(), scatterRng.float()]);

  const delaunay = Delaunay.from(points);
  const voronoi = delaunay.voronoi([0, 0, 1, 1]);

  return points.map((_, i) => {
    const hopIndex = Math.min(
      dna.timeline.frameCount - 1,
      Math.max(0, Math.round(points[i][0] * (dna.timeline.frameCount - 1))),
    );
    const centroid = dna.timeline.frameCount > 0 ? dna.timeline.spectralCentroid[hopIndex] : 0;
    const polygonRaw = voronoi.cellPolygon(i);
    return {
      polygon: polygonRaw ? (Array.from(polygonRaw) as [number, number][]) : null,
      hue: (colorRng.range(0, 60) + centroid * 0.05) % 360,
      lightness: 35 + colorRng.range(0, 30),
    };
  });
}

export const voronoiRendererFactory: RendererFactory = {
  capabilities: CAPABILITIES,
  create: () => new VoronoiRenderer(),
};
