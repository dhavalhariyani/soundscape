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
  id: "circle-packing",
  version: 1,
  displayName: "Circle Packing",
  contextKind: "2d",
  determinism: "bit-exact",
  supportsLive: true,
};

const BOUNDARY_RADIUS = 0.44; // circular canvas boundary, mandala-consistent
const MIN_CIRCLE = 0.0045;
const MIN_CIRCLES = 130; // sparse tracks get seeded filler so packing stays dense

interface PackedCircle {
  x: number;
  y: number;
  radius: number;
  hue: number;
  /** ring count inside the circle — louder moments pack more rings */
  rings: number;
}

class CirclePackingRenderer implements SoundscapeRenderer {
  readonly capabilities = CAPABILITIES;

  private mount: RendererMount | null = null;
  private transform: Transform | null = null;
  private palette: Palette | null = null;
  private circles: PackedCircle[] = [];

  // live-mode state (cosmetic path only)
  private liveCircles: PackedCircle[] = [];
  private liveRng: SeededRng | null = null;
  private rmsEma = 0;

  init(mount: RendererMount): void {
    this.mount = mount;
    this.transform = createTransform(mount.width, mount.height);

    const baseHue = ((mount.dna.summary.dominantChroma / 12) * 360 + mount.rng.fork("hue").range(-15, 15) + 360) % 360;
    this.palette = createPalette(mount.rng.fork("color"), baseHue);
    this.circles = packFromDNA(mount, this.palette);

    this.liveCircles = [];
    this.liveRng = mount.rng.fork("live");
    this.rmsEma = 0;

    this.paintGround();
  }

  renderFrame(req: RenderFrameRequest): void {
    if (!this.mount) throw new Error("CirclePackingRenderer.renderFrame called before init");
    if (req.frameIndex !== "final" && req.frameIndex !== 0) return; // static piece
    this.paintGround();
    for (const c of this.circles) this.paintCircle(c);
    this.paintBoundary();
  }

  liveFrame(live: LiveFeatures, _frameIndex: number): void {
    if (!this.mount) return;
    // Attack detection: a beat is an rms jump well above its running average.
    const isAttack = live.rms > 0.02 && live.rms > this.rmsEma * 1.5;
    this.rmsEma = this.rmsEma * 0.92 + live.rms * 0.08;

    if (isAttack && this.liveCircles.length < 500) {
      const rng = this.liveRng!;
      const theta = rng.range(0, Math.PI * 2);
      const dist = Math.sqrt(rng.float()) * (BOUNDARY_RADIUS - MIN_CIRCLE);
      const candidate = { x: 0.5 + Math.cos(theta) * dist, y: 0.5 + Math.sin(theta) * dist };
      const radius = fitRadius(candidate.x, candidate.y, 0.02 + live.rms * 0.25, this.liveCircles);
      if (radius >= MIN_CIRCLE) {
        const circle: PackedCircle = {
          ...candidate,
          radius,
          hue: lerpHue(this.palette!.hues[0], this.palette!.hues[2], rng.float()),
          rings: 1 + Math.round(Math.min(1, live.rms * 5) * 4),
        };
        this.liveCircles.push(circle);
        this.paintCircle(circle); // accumulate — each beat stamps and stays
      }
    }
    if (this.liveCircles.length === 1) this.paintBoundary();
  }

  dispose(): void {
    this.mount = null;
    this.transform = null;
    this.palette = null;
    this.circles = [];
    this.liveCircles = [];
    this.liveRng = null;
  }

  // ----------------------------------------------------------------- drawing

  private paintGround(): void {
    const { ctx, width, height } = this.mount!;
    const palette = this.palette!;
    const grad = ctx.createRadialGradient(width / 2, height / 2, 0, width / 2, height / 2, Math.max(width, height) * 0.72);
    grad.addColorStop(0, palette.paper);
    grad.addColorStop(1, palette.background);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  }

  private paintCircle(c: PackedCircle): void {
    const { ctx } = this.mount!;
    const t = this.transform!;
    const cx = t.x(c.x);
    const cy = t.y(c.y);
    const r = t.len(c.radius);

    // Soft interior glow toward the rim gives each circle body.
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    grad.addColorStop(0, hsl(c.hue, 60, 30, 0.25));
    grad.addColorStop(1, hsl(c.hue, 70, 45, 0.06));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = hsl(c.hue, 72, 62, 0.85);
    ctx.lineWidth = Math.max(0.6, t.len(0.0014));
    ctx.stroke();

    // Concentric inner rings — louder moments ring more.
    for (let k = 1; k <= c.rings; k++) {
      const rr = r * (1 - k * 0.22);
      if (rr < t.len(0.002)) break;
      ctx.strokeStyle = hsl(c.hue, 60, 68, 0.3);
      ctx.lineWidth = Math.max(0.4, t.len(0.0007));
      ctx.beginPath();
      ctx.arc(cx, cy, rr, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  private paintBoundary(): void {
    const { ctx } = this.mount!;
    const t = this.transform!;
    ctx.strokeStyle = hsl(0, 0, 100, 0.16);
    ctx.lineWidth = Math.max(0.5, t.len(0.001));
    ctx.beginPath();
    ctx.arc(t.x(0.5), t.y(0.5), t.len(BOUNDARY_RADIUS + 0.015), 0, Math.PI * 2);
    ctx.stroke();
  }
}

/** Largest radius a circle at (x, y) can reach before touching a neighbor or the boundary. */
function fitRadius(x: number, y: number, cap: number, placed: PackedCircle[]): number {
  const toCenter = Math.hypot(x - 0.5, y - 0.5);
  let radius = Math.min(cap, BOUNDARY_RADIUS - toCenter);
  for (const other of placed) {
    const gap = Math.hypot(x - other.x, y - other.y) - other.radius;
    if (gap < radius) radius = gap;
    if (radius < MIN_CIRCLE) return 0;
  }
  return radius;
}

/**
 * Beats and onsets become circles, strongest first so the loudest hits anchor
 * the composition as the biggest discs; each circle grows until it touches a
 * neighbor or the boundary — the packing IS the rhythm made visible. Sparse
 * or beatless tracks get seeded filler circles so the artwork stays rich.
 */
function packFromDNA(mount: RendererMount, palette: Palette): PackedCircle[] {
  const { dna, rng } = mount;
  const duration = dna.provenance.durationSeconds || 1;
  const placeRng = rng.fork("place");
  const fillRng = rng.fork("fill");
  const n = dna.timeline.frameCount;

  const events = [...dna.events.onsets, ...dna.events.beats]
    .sort((a, b) => b.strength - a.strength || a.timeSeconds - b.timeSeconds)
    .slice(0, 400);

  const circles: PackedCircle[] = [];

  const hueAt = (tNorm: number): number => {
    const hop = n > 0 ? Math.min(n - 1, Math.floor(tNorm * n)) : 0;
    const centroid = n > 0 ? dna.timeline.spectralCentroid[hop] : 0;
    return lerpHue(palette.hues[0], palette.hues[2], Math.min(1, centroid / 400));
  };

  const place = (cap: number, tNorm: number, loudness: number, rngStream: SeededRng): void => {
    // Deterministic best-of-K candidate placement: try a few spots, keep the
    // one that fits the largest circle — classic packing look, zero retries.
    let best: PackedCircle | null = null;
    for (let attempt = 0; attempt < 6; attempt++) {
      const theta = rngStream.range(0, Math.PI * 2);
      const dist = Math.sqrt(rngStream.float()) * (BOUNDARY_RADIUS - MIN_CIRCLE);
      const x = 0.5 + Math.cos(theta) * dist;
      const y = 0.5 + Math.sin(theta) * dist;
      const radius = fitRadius(x, y, cap, circles);
      if (radius >= MIN_CIRCLE && (!best || radius > best.radius)) {
        best = { x, y, radius, hue: hueAt(tNorm), rings: 1 + Math.round(Math.min(1, loudness) * 4) };
      }
    }
    if (best) circles.push(best);
  };

  for (const e of events) {
    place(0.035 + Math.min(1, e.strength) * 0.1, e.timeSeconds / duration, e.strength, placeRng);
  }

  // Filler pass keeps quiet/ambient tracks from looking empty; smaller caps
  // so filler reads as texture between the rhythmic anchors.
  for (let i = circles.length; i < MIN_CIRCLES; i++) {
    place(0.03, fillRng.float(), 0.3, fillRng);
  }

  return circles;
}

export const circlePackingRendererFactory: RendererFactory = {
  capabilities: CAPABILITIES,
  create: () => new CirclePackingRenderer(),
};
