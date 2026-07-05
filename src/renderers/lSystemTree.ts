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

const CAPABILITIES: RendererCapabilities = {
  id: "lsystem-tree",
  version: 1,
  displayName: "L-System Tree",
  contextKind: "2d",
  determinism: "bit-exact",
  supportsLive: true,
};

const MAX_DEPTH = 9;
const SEGMENT_BUDGET = 3600; // hard cap so 3-way branching can't explode

/**
 * A branching structure precomputed once in init() from the DNA + seeded rng,
 * then drawn (optionally with a sway offset in live mode) — precomputing keeps
 * the live path cheap and guarantees the deterministic path draws the exact
 * same tree every time regardless of how often it's rendered.
 */
interface Segment {
  x: number;
  y: number;
  angle: number; // radians, -PI/2 is straight up
  length: number;
  width: number;
  depth: number;
  /** 0-1 time position in the track this segment "grew" at (depth-mapped). */
  tNorm: number;
}

interface Blossom {
  x: number;
  y: number;
  radius: number;
  hue: number;
}

class LSystemTreeRenderer implements SoundscapeRenderer {
  readonly capabilities = CAPABILITIES;

  private mount: RendererMount | null = null;
  private transform: Transform | null = null;
  private palette: Palette | null = null;
  private segments: Segment[] = [];
  private blossoms: Blossom[] = [];

  init(mount: RendererMount): void {
    this.mount = mount;
    this.transform = createTransform(mount.width, mount.height);

    const baseHue = ((mount.dna.summary.dominantChroma / 12) * 360 + mount.rng.fork("hue").range(-15, 15) + 360) % 360;
    this.palette = createPalette(mount.rng.fork("color"), baseHue);

    const grown = growTree(mount, this.palette);
    this.segments = grown.segments;
    this.blossoms = grown.blossoms;

    this.paintGround();
  }

  renderFrame(req: RenderFrameRequest): void {
    if (!this.mount) throw new Error("LSystemTreeRenderer.renderFrame called before init");
    if (req.frameIndex !== "final" && req.frameIndex !== 0) return; // static piece
    this.paintGround();
    this.paintTree(0);
    this.paintBlossoms(1);
  }

  liveFrame(live: LiveFeatures, frameIndex: number): void {
    if (!this.mount) return;
    // The whole precomputed tree sways with the live signal — angle offset
    // scales with depth so tips move more than the trunk, like wind.
    this.paintGround();
    this.paintTree(Math.sin(frameIndex * 0.045) * (0.02 + live.rms * 0.35));
    this.paintBlossoms(0.7 + Math.min(1.6, live.rms * 6));
  }

  dispose(): void {
    this.mount = null;
    this.transform = null;
    this.palette = null;
    this.segments = [];
    this.blossoms = [];
  }

  // ----------------------------------------------------------------- drawing

  private paintGround(): void {
    const { ctx, width, height } = this.mount!;
    const palette = this.palette!;
    // Vertical gradient — light gathers near the canopy, dark at the roots.
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, palette.paper);
    grad.addColorStop(1, palette.background);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // Faint ground line the tree stands on.
    const t = this.transform!;
    ctx.strokeStyle = hsl(0, 0, 100, 0.08);
    ctx.lineWidth = Math.max(0.5, t.len(0.001));
    ctx.beginPath();
    ctx.moveTo(t.x(0.18), t.y(0.92));
    ctx.lineTo(t.x(0.82), t.y(0.92));
    ctx.stroke();
  }

  private paintTree(swayPerDepth: number): void {
    const { ctx } = this.mount!;
    const t = this.transform!;
    const palette = this.palette!;
    ctx.lineCap = "round";

    for (const seg of this.segments) {
      const sway = swayPerDepth * seg.depth;
      const angle = seg.angle + sway;
      const x2 = seg.x + Math.cos(angle) * seg.length;
      const y2 = seg.y + Math.sin(angle) * seg.length;

      // Trunk is near-ink; branches brighten and warm toward the tips.
      const depthT = seg.depth / MAX_DEPTH;
      const hue = lerpHue(palette.hues[0], palette.hues[1], depthT);
      ctx.strokeStyle = hsl(hue, 30 + depthT * 35, 22 + depthT * 38, 0.92);
      ctx.lineWidth = Math.max(0.5, t.len(seg.width));
      ctx.beginPath();
      ctx.moveTo(t.x(seg.x), t.y(seg.y));
      ctx.lineTo(t.x(x2), t.y(y2));
      ctx.stroke();
    }
  }

  private paintBlossoms(scale: number): void {
    const { ctx } = this.mount!;
    const t = this.transform!;
    for (const b of this.blossoms) {
      const r = Math.max(0.6, t.len(b.radius * scale));
      const grad = ctx.createRadialGradient(t.x(b.x), t.y(b.y), 0, t.x(b.x), t.y(b.y), r * 2.2);
      grad.addColorStop(0, hsl(b.hue, 85, 70, 0.85));
      grad.addColorStop(1, hsl(b.hue, 85, 60, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(t.x(b.x), t.y(b.y), r * 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

/**
 * Grows the tree from the DNA:
 *  - pitch  -> branching angle spread (higher voice = wider, airier crown)
 *  - tempo  -> branching factor (fast tracks fork into 3, slow into 2)
 *  - volume -> trunk thickness, and the track's energy curve scales branch
 *              length depth-by-depth, so the song's dynamics shape the
 *              silhouette from roots (start) to canopy (end)
 *  - onsets -> blossom density at the tips, hued by the spectral centroid
 */
function growTree(mount: RendererMount, palette: Palette): { segments: Segment[]; blossoms: Blossom[] } {
  const { dna } = mount;
  const { summary, timeline } = dna;

  const pitch = summary.meanPitchHz ?? 220;
  const angleSpread = 0.28 + Math.min(1, Math.max(0, (pitch - 80) / 520)) * 0.5; // 0.28-0.78 rad
  const bpm = summary.bpm ?? 100;
  const threeWayChance = Math.min(0.85, Math.max(0, (bpm - 70) / 130)); // fast music forks more
  const trunkWidth = 0.011 * (0.6 + Math.min(1.6, summary.meanRms * 6));

  const angleRng = mount.rng.fork("angles");
  const lengthRng = mount.rng.fork("lengths");
  const forkRng = mount.rng.fork("forks");
  const blossomRng = mount.rng.fork("blossoms");

  /** Mean energy of the timeline slice this depth band corresponds to. */
  const energyAt = (depthT: number): number => {
    const n = timeline.frameCount;
    if (n === 0) return 0.5;
    const start = Math.floor(depthT * n * 0.9);
    const end = Math.min(n, start + Math.max(1, Math.floor(n / MAX_DEPTH)));
    let sum = 0;
    for (let i = start; i < end; i++) sum += timeline.energy[i];
    return Math.min(1.5, (sum / (end - start)) * 3);
  };

  const segments: Segment[] = [];
  const blossoms: Blossom[] = [];
  const tips: { x: number; y: number; tNorm: number }[] = [];

  // Iterative stack keeps growth order deterministic and budget-capped.
  const stack: Segment[] = [
    { x: 0.5, y: 0.92, angle: -Math.PI / 2, length: 0.15, width: trunkWidth, depth: 0, tNorm: 0 },
  ];

  while (stack.length > 0 && segments.length < SEGMENT_BUDGET) {
    const seg = stack.pop()!;
    segments.push(seg);

    const x2 = seg.x + Math.cos(seg.angle) * seg.length;
    const y2 = seg.y + Math.sin(seg.angle) * seg.length;

    if (seg.depth >= MAX_DEPTH) {
      tips.push({ x: x2, y: y2, tNorm: seg.tNorm });
      continue;
    }

    const childDepthT = (seg.depth + 1) / MAX_DEPTH;
    const growth = 0.62 + energyAt(childDepthT) * 0.14;
    const children = forkRng.float() < threeWayChance ? 3 : 2;

    for (let c = 0; c < children; c++) {
      const spreadPos = c / (children - 1) - 0.5; // -0.5..0.5
      stack.push({
        x: x2,
        y: y2,
        angle: seg.angle + spreadPos * 2 * angleSpread + angleRng.range(-0.09, 0.09),
        length: seg.length * growth * lengthRng.range(0.88, 1.08),
        width: seg.width * 0.66,
        depth: seg.depth + 1,
        tNorm: childDepthT,
      });
    }
  }

  // Blossom density follows how eventful the track is (onsets per second).
  const eventfulness = dna.events.onsets.length / Math.max(1, summary.durationSeconds);
  const blossomChance = Math.min(0.85, 0.2 + eventfulness * 0.12);
  const n = timeline.frameCount;
  for (const tip of tips) {
    if (blossomRng.float() > blossomChance) continue;
    const hop = n > 0 ? Math.min(n - 1, Math.floor(tip.tNorm * n)) : 0;
    const centroid = n > 0 ? timeline.spectralCentroid[hop] : 0;
    blossoms.push({
      x: tip.x,
      y: tip.y,
      radius: blossomRng.range(0.0022, 0.0058),
      hue: lerpHue(palette.hues[1], palette.hues[2], Math.min(1, centroid / 400)),
    });
  }

  return { segments, blossoms };
}

export const lSystemTreeRendererFactory: RendererFactory = {
  capabilities: CAPABILITIES,
  create: () => new LSystemTreeRenderer(),
};
