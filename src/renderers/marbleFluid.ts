import { createTransform, type Transform } from "./shared/transform";
import { createPalette, hsl, lerpHue, type Palette } from "./shared/palette";
import type {
  LiveFeatures,
  RenderFrameRequest,
  RendererCapabilities,
  RendererFactory,
  RendererMount,
  SoundscapeRenderer,
} from "./contract";
import type { SeededRng } from "../determinism/prng";

const CAPABILITIES: RendererCapabilities = {
  id: "marble-fluid",
  version: 1,
  displayName: "Marble Fluid",
  contextKind: "2d",
  determinism: "bit-exact",
  supportsLive: true,
};

const DROP_VERTICES = 96;
const MAX_DROPS = 90;

/**
 * Mathematical paper marbling (the classic closed-form technique — no
 * timestep simulation, fully deterministic):
 *
 *  - Ink drop of radius r at c displaces every existing point p outward:
 *      p' = c + (p - c) * sqrt(1 + r^2 / |p - c|^2)
 *    New drops are circles; older drops bend around them. Beats are drops.
 *
 *  - A tine stroke (comb) along direction d with axis point a shears points
 *    sideways with exponential falloff from the tine line:
 *      p' = p + d * (A * lambda / (dist + lambda))
 *    The track's energy curve drives stroke strength; combing is what turns
 *    concentric blobs into the characteristic marbled feathering.
 */
interface MarbleDrop {
  points: Float32Array; // flat [x,y,...] polygon, already displaced by later drops/combs
  hue: number;
  lightness: number;
}

class MarbleFluidRenderer implements SoundscapeRenderer {
  readonly capabilities = CAPABILITIES;

  private mount: RendererMount | null = null;
  private transform: Transform | null = null;
  private palette: Palette | null = null;
  private drops: MarbleDrop[] = [];

  // live-mode state (cosmetic path only)
  private liveDrops: MarbleDrop[] = [];
  private liveRng: SeededRng | null = null;
  private rmsEma = 0;

  init(mount: RendererMount): void {
    this.mount = mount;
    this.transform = createTransform(mount.width, mount.height);

    const baseHue = ((mount.dna.summary.dominantChroma / 12) * 360 + mount.rng.fork("hue").range(-15, 15) + 360) % 360;
    this.palette = createPalette(mount.rng.fork("color"), baseHue);
    this.drops = marbleFromDNA(mount, this.palette);

    this.liveDrops = [];
    this.liveRng = mount.rng.fork("live");
    this.rmsEma = 0;

    this.paintBath();
  }

  renderFrame(req: RenderFrameRequest): void {
    if (!this.mount) throw new Error("MarbleFluidRenderer.renderFrame called before init");
    if (req.frameIndex !== "final" && req.frameIndex !== 0) return; // static piece
    this.paintBath();
    for (const drop of this.drops) this.paintDrop(drop);
  }

  liveFrame(live: LiveFeatures, _frameIndex: number): void {
    if (!this.mount) return;
    const isAttack = live.rms > 0.02 && live.rms > this.rmsEma * 1.5;
    this.rmsEma = this.rmsEma * 0.92 + live.rms * 0.08;
    if (!isAttack || this.liveDrops.length >= 80) return;

    // Each hit drops fresh pigment into the bath, bending everything before it.
    const rng = this.liveRng!;
    const center = { x: rng.range(0.25, 0.75), y: rng.range(0.25, 0.75) };
    const radius = 0.04 + Math.min(0.14, live.rms * 0.6);
    for (const existing of this.liveDrops) displaceByDrop(existing.points, center, radius);
    this.liveDrops.push(makeCircleDrop(center, radius, this.nextHue(rng), this.liveDrops.length));

    this.paintBath();
    for (const drop of this.liveDrops) this.paintDrop(drop);
  }

  private nextHue(rng: SeededRng): number {
    const palette = this.palette!;
    return lerpHue(palette.hues[0], palette.hues[2], rng.float());
  }

  dispose(): void {
    this.mount = null;
    this.transform = null;
    this.palette = null;
    this.drops = [];
    this.liveDrops = [];
    this.liveRng = null;
  }

  // ----------------------------------------------------------------- drawing

  private paintBath(): void {
    const { ctx, width, height } = this.mount!;
    const palette = this.palette!;
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, palette.paper);
    grad.addColorStop(1, palette.background);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  }

  private paintDrop(drop: MarbleDrop): void {
    const { ctx } = this.mount!;
    const t = this.transform!;
    const pts = drop.points;
    ctx.beginPath();
    ctx.moveTo(t.x(pts[0]), t.y(pts[1]));
    for (let i = 2; i < pts.length; i += 2) ctx.lineTo(t.x(pts[i]), t.y(pts[i + 1]));
    ctx.closePath();
    ctx.fillStyle = hsl(drop.hue, 58, drop.lightness);
    ctx.fill();
    // A hairline rim slightly darker than the fill keeps adjacent same-hue
    // bands legible — mimics the pigment edge in real marbling.
    ctx.strokeStyle = hsl(drop.hue, 62, Math.max(8, drop.lightness - 14), 0.5);
    ctx.lineWidth = Math.max(0.4, t.len(0.0006));
    ctx.stroke();
  }
}

function makeCircleDrop(center: { x: number; y: number }, radius: number, hue: number, index: number): MarbleDrop {
  const points = new Float32Array(DROP_VERTICES * 2);
  for (let v = 0; v < DROP_VERTICES; v++) {
    const a = (v / DROP_VERTICES) * Math.PI * 2;
    points[v * 2] = center.x + Math.cos(a) * radius;
    points[v * 2 + 1] = center.y + Math.sin(a) * radius;
  }
  // Alternate light/dark bands of the hue so nested drops read as rings.
  return { points, hue, lightness: index % 2 === 0 ? 52 : 30 };
}

/** p' = c + (p - c) * sqrt(1 + r^2 / |p - c|^2) for every polygon vertex. */
function displaceByDrop(points: Float32Array, center: { x: number; y: number }, radius: number): void {
  const r2 = radius * radius;
  for (let i = 0; i < points.length; i += 2) {
    const dx = points[i] - center.x;
    const dy = points[i + 1] - center.y;
    const d2 = dx * dx + dy * dy;
    if (d2 < 1e-12) continue;
    const scale = Math.sqrt(1 + r2 / d2);
    points[i] = center.x + dx * scale;
    points[i + 1] = center.y + dy * scale;
  }
}

/** Tine comb: shear along `dir`, falling off exponentially with distance from the line through `axisPoint` perpendicular to `normal`. */
function combStroke(
  points: Float32Array,
  axisPoint: { x: number; y: number },
  normal: { x: number; y: number },
  dir: { x: number; y: number },
  amplitude: number,
  falloff: number,
): void {
  for (let i = 0; i < points.length; i += 2) {
    const dist = Math.abs((points[i] - axisPoint.x) * normal.x + (points[i + 1] - axisPoint.y) * normal.y);
    const shift = (amplitude * falloff) / (dist + falloff);
    points[i] += dir.x * shift;
    points[i + 1] += dir.y * shift;
  }
}

/**
 * Beats/onsets in time order become drops (each displacing all before it),
 * then the energy curve combs alternating tine strokes across the bath —
 * loud tracks get combed hard into feathered swirls, quiet ones stay calm.
 */
function marbleFromDNA(mount: RendererMount, palette: Palette): MarbleDrop[] {
  const { dna, rng } = mount;
  const duration = dna.provenance.durationSeconds || 1;
  const n = dna.timeline.frameCount;
  const placeRng = rng.fork("place");
  const combRng = rng.fork("comb");

  const events = [...dna.events.onsets, ...dna.events.beats]
    .sort((a, b) => a.timeSeconds - b.timeSeconds)
    .slice(0, MAX_DROPS);

  // Sparse tracks still get a full bath: synthesize drops from the energy curve.
  const dropSpecs: { tNorm: number; strength: number }[] =
    events.length >= 12
      ? events.map((e) => ({ tNorm: e.timeSeconds / duration, strength: e.strength }))
      : Array.from({ length: 36 }, (_, i) => ({ tNorm: i / 36, strength: 0.5 + placeRng.float() * 0.5 }));

  const drops: MarbleDrop[] = [];
  for (let i = 0; i < dropSpecs.length; i++) {
    const spec = dropSpecs[i];
    const hop = n > 0 ? Math.min(n - 1, Math.floor(spec.tNorm * n)) : 0;
    const centroid = n > 0 ? dna.timeline.spectralCentroid[hop] : 0;
    // Drops cluster loosely around a slow seeded walk — real marbling drips
    // land near each other, which is what builds the nested-ring stones.
    const cx = 0.5 + Math.sin(spec.tNorm * Math.PI * 2 + placeRng.range(-0.4, 0.4)) * 0.18;
    const cy = 0.5 + Math.cos(spec.tNorm * Math.PI * 1.7 + placeRng.range(-0.4, 0.4)) * 0.18;
    const center = { x: cx, y: cy };
    const radius = 0.03 + Math.min(1, spec.strength) * 0.075;

    for (const existing of drops) displaceByDrop(existing.points, center, radius);
    const drop = makeCircleDrop(center, radius, lerpHue(palette.hues[0], palette.hues[2], Math.min(1, centroid / 400)), i);
    drops.push(drop);
  }

  // Comb passes: count scales with tempo, amplitude with overall energy.
  const bpm = dna.summary.bpm ?? 90;
  const combCount = 2 + Math.min(4, Math.round(bpm / 60));
  const energyAmp = Math.min(0.2, 0.05 + dna.summary.meanEnergy * 0.6);
  for (let c = 0; c < combCount; c++) {
    const horizontal = c % 2 === 0;
    const axis = combRng.range(0.15, 0.85);
    const sign = combRng.float() < 0.5 ? 1 : -1;
    const axisPoint = horizontal ? { x: 0, y: axis } : { x: axis, y: 0 };
    const normal = horizontal ? { x: 0, y: 1 } : { x: 1, y: 0 };
    const dir = horizontal ? { x: sign, y: 0 } : { x: 0, y: sign };
    for (const drop of drops) {
      combStroke(drop.points, axisPoint, normal, dir, energyAmp * combRng.range(0.7, 1.3), combRng.range(0.015, 0.05));
    }
  }

  return drops;
}

export const marbleFluidRendererFactory: RendererFactory = {
  capabilities: CAPABILITIES,
  create: () => new MarbleFluidRenderer(),
};
