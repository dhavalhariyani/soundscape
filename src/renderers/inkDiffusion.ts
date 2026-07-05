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
  id: "ink-diffusion",
  version: 1,
  displayName: "Ink Diffusion",
  contextKind: "2d",
  determinism: "bit-exact",
  supportsLive: true,
};

const MAX_DROPS = 42;
const LAYERS_PER_DROP = 26; // stacked low-alpha deformed layers = watercolor bleed
const BASE_VERTICES = 14;
const DEFORM_PASSES = 4; // 14 -> 224 vertices per layer outline

/**
 * One ink drop: a base polygon plus per-layer deformations, all precomputed
 * deterministically in init(). The classic watercolor algorithm (Tyler
 * Hobbs' technique): repeatedly subdivide each polygon edge and push the
 * midpoint along a random offset scaled by a per-vertex "wobble budget";
 * stacking many such outlines at very low alpha reads as pigment bleeding
 * into wet paper.
 */
interface InkDrop {
  layers: Float32Array[]; // each layer: flat [x0,y0,x1,y1,...] polygon
  hue: number;
  alpha: number;
}

class InkDiffusionRenderer implements SoundscapeRenderer {
  readonly capabilities = CAPABILITIES;

  private mount: RendererMount | null = null;
  private transform: Transform | null = null;
  private palette: Palette | null = null;
  private drops: InkDrop[] = [];

  // live-mode state (cosmetic path only)
  private liveRng: SeededRng | null = null;
  private rmsEma = 0;
  private liveDropCount = 0;

  init(mount: RendererMount): void {
    this.mount = mount;
    this.transform = createTransform(mount.width, mount.height);

    const baseHue = ((mount.dna.summary.dominantChroma / 12) * 360 + mount.rng.fork("hue").range(-15, 15) + 360) % 360;
    this.palette = createPalette(mount.rng.fork("color"), baseHue);
    this.drops = buildDrops(mount, this.palette);

    this.liveRng = mount.rng.fork("live");
    this.rmsEma = 0;
    this.liveDropCount = 0;

    this.paintPaper();
  }

  renderFrame(req: RenderFrameRequest): void {
    if (!this.mount) throw new Error("InkDiffusionRenderer.renderFrame called before init");
    if (req.frameIndex !== "final" && req.frameIndex !== 0) return; // static piece
    this.paintPaper();
    for (const drop of this.drops) this.paintDrop(drop);
    this.paintGrain();
  }

  liveFrame(live: LiveFeatures, _frameIndex: number): void {
    if (!this.mount) return;
    const isAttack = live.rms > 0.02 && live.rms > this.rmsEma * 1.5;
    this.rmsEma = this.rmsEma * 0.92 + live.rms * 0.08;
    if (!isAttack || this.liveDropCount > 200) return;

    // Each detected hit bleeds a fresh blot into the paper, accumulating.
    const rng = this.liveRng!;
    const drop = makeDrop(
      { x: rng.range(0.15, 0.85), y: rng.range(0.15, 0.85) },
      0.03 + Math.min(0.12, live.rms * 0.5),
      lerpHue(this.palette!.hues[0], this.palette!.hues[2], rng.float()),
      rng,
      12, // fewer layers live — keeps the frame cheap
    );
    this.liveDropCount++;
    this.paintDrop(drop);
  }

  dispose(): void {
    this.mount = null;
    this.transform = null;
    this.palette = null;
    this.drops = [];
    this.liveRng = null;
  }

  // ----------------------------------------------------------------- drawing

  private paintPaper(): void {
    const { ctx, width, height } = this.mount!;
    const palette = this.palette!;
    // Watercolor wants light paper — this renderer is the gallery's one
    // bright piece, so the wash colors read like pigment, not neon.
    const grad = ctx.createRadialGradient(width / 2, height / 2, 0, width / 2, height / 2, Math.max(width, height) * 0.75);
    grad.addColorStop(0, "#f4f0e6");
    grad.addColorStop(1, "#e6e0d2");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
    void palette;
  }

  private paintDrop(drop: InkDrop): void {
    const { ctx } = this.mount!;
    const t = this.transform!;
    ctx.fillStyle = hsl(drop.hue, 62, 46, drop.alpha);
    for (const layer of drop.layers) {
      ctx.beginPath();
      ctx.moveTo(t.x(layer[0]), t.y(layer[1]));
      for (let i = 2; i < layer.length; i += 2) {
        ctx.lineTo(t.x(layer[i]), t.y(layer[i + 1]));
      }
      ctx.closePath();
      ctx.fill();
    }
  }

  /** Sparse deterministic paper grain on top — sells the wet-paper texture. */
  private paintGrain(): void {
    const { ctx, width, height } = this.mount!;
    ctx.fillStyle = "rgba(90, 80, 60, 0.05)";
    for (let py = 0; py < height; py += 3) {
      for (let px = 0; px < width; px += 3) {
        const h = Math.sin(px * 12.9898 + py * 78.233) * 43758.5453;
        if (h - Math.floor(h) > 0.93) ctx.fillRect(px, py, 1, 1);
      }
    }
  }
}

/** Onsets/beats become drops: time -> x position, strength -> size, spectral centroid -> hue. */
function buildDrops(mount: RendererMount, palette: Palette): InkDrop[] {
  const { dna, rng } = mount;
  const duration = dna.provenance.durationSeconds || 1;
  const n = dna.timeline.frameCount;
  const placeRng = rng.fork("place");
  const shapeRng = rng.fork("shape");

  const events = [...dna.events.onsets, ...dna.events.beats]
    .sort((a, b) => b.strength - a.strength || a.timeSeconds - b.timeSeconds)
    .slice(0, MAX_DROPS)
    .sort((a, b) => a.timeSeconds - b.timeSeconds); // paint in time order — later drops bleed over earlier

  const drops: InkDrop[] = [];
  for (const e of events) {
    const tNorm = e.timeSeconds / duration;
    const hop = n > 0 ? Math.min(n - 1, Math.floor(tNorm * n)) : 0;
    const centroid = n > 0 ? dna.timeline.spectralCentroid[hop] : 0;
    drops.push(
      makeDrop(
        { x: 0.12 + tNorm * 0.76, y: placeRng.range(0.2, 0.8) },
        0.035 + Math.min(1, e.strength) * 0.085,
        lerpHue(palette.hues[0], palette.hues[2], Math.min(1, centroid / 400)),
        shapeRng,
        LAYERS_PER_DROP,
      ),
    );
  }

  // Silent/ambient fallback: a few centered washes from the energy envelope.
  if (drops.length < 6) {
    for (let i = drops.length; i < 10; i++) {
      drops.push(
        makeDrop(
          { x: placeRng.range(0.25, 0.75), y: placeRng.range(0.25, 0.75) },
          placeRng.range(0.05, 0.12),
          lerpHue(palette.hues[0], palette.hues[1], placeRng.float()),
          shapeRng,
          LAYERS_PER_DROP,
        ),
      );
    }
  }
  return drops;
}

function makeDrop(center: { x: number; y: number }, radius: number, hue: number, rng: SeededRng, layerCount: number): InkDrop {
  // Base polygon: a slightly irregular circle with a per-vertex wobble budget.
  const base: number[] = [];
  const wobble: number[] = [];
  for (let v = 0; v < BASE_VERTICES; v++) {
    const a = (v / BASE_VERTICES) * Math.PI * 2;
    const r = radius * rng.range(0.8, 1.15);
    base.push(center.x + Math.cos(a) * r, center.y + Math.sin(a) * r);
    wobble.push(rng.range(0.3, 1));
  }

  const layers: Float32Array[] = [];
  for (let layer = 0; layer < layerCount; layer++) {
    layers.push(deform(base, wobble, radius * 0.45, rng));
  }
  return { layers, hue, alpha: 0.05 };
}

/** Midpoint-displacement deformation: DEFORM_PASSES rounds of subdivide-and-push. */
function deform(base: number[], wobble: number[], magnitude: number, rng: SeededRng): Float32Array {
  let points = base.slice();
  let budgets = wobble.slice();
  let mag = magnitude;

  for (let pass = 0; pass < DEFORM_PASSES; pass++) {
    const nextPoints: number[] = [];
    const nextBudgets: number[] = [];
    const count = points.length / 2;
    for (let i = 0; i < count; i++) {
      const x1 = points[i * 2];
      const y1 = points[i * 2 + 1];
      const x2 = points[((i + 1) % count) * 2];
      const y2 = points[((i + 1) % count) * 2 + 1];
      const budget = (budgets[i] + budgets[(i + 1) % count]) / 2;

      nextPoints.push(x1, y1);
      nextBudgets.push(budgets[i]);
      // Gaussian-ish midpoint push (sum of two uniforms), scaled by budget.
      const push = (rng.float() + rng.float() - 1) * mag * budget;
      const angle = rng.range(0, Math.PI * 2);
      nextPoints.push((x1 + x2) / 2 + Math.cos(angle) * push, (y1 + y2) / 2 + Math.sin(angle) * push);
      nextBudgets.push(budget * rng.range(0.4, 0.9));
    }
    points = nextPoints;
    budgets = nextBudgets;
    mag *= 0.5;
  }
  return new Float32Array(points);
}

export const inkDiffusionRendererFactory: RendererFactory = {
  capabilities: CAPABILITIES,
  create: () => new InkDiffusionRenderer(),
};
