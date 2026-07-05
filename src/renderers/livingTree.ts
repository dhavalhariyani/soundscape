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
  id: "living-tree",
  version: 1,
  displayName: "Living Tree",
  contextKind: "2d",
  determinism: "bit-exact",
  supportsLive: true,
};

const MAX_DEPTH = 9;
const SEGMENT_BUDGET = 3200;
const MAX_LEAVES = 1400;
const GROWTH_FRAMES = 300; // frame-stepped deterministic growth animation length

/**
 * A tree where TIME IS THE TRACK: every branch and leaf carries a birth
 * moment on the song's 0-1 timeline. Branches are born as the song advances
 * depth by depth — but their exact birth is pulled earlier/later by the
 * energy around them, so growth spurts land on the loud passages. Leaves are
 * born on onsets. Rendering at progress p draws exactly the tree as it stood
 * p of the way through the song; p=1 is the final artwork.
 */
interface Segment {
  x: number;
  y: number;
  angle: number;
  length: number;
  width: number;
  depth: number;
  birth: number; // 0-1 progress at which this segment starts growing
  growDur: number; // progress span over which it extends to full length
}

interface Leaf {
  /** parent segment index — leaf rides at `along` of that segment's length */
  seg: number;
  along: number;
  side: number; // -1 | 1
  size: number;
  hue: number;
  birth: number;
  flower: boolean; // strong beats bloom flowers instead of leaves
}

class LivingTreeRenderer implements SoundscapeRenderer {
  readonly capabilities = CAPABILITIES;

  private mount: RendererMount | null = null;
  private transform: Transform | null = null;
  private palette: Palette | null = null;
  private segments: Segment[] = [];
  private leaves: Leaf[] = [];

  // live-mode state: the music's loudness feeds growth
  private liveProgress = 0;

  init(mount: RendererMount): void {
    this.mount = mount;
    this.transform = createTransform(mount.width, mount.height);

    const baseHue = ((mount.dna.summary.dominantChroma / 12) * 360 + mount.rng.fork("hue").range(-15, 15) + 360) % 360;
    this.palette = createPalette(mount.rng.fork("color"), baseHue);

    const grown = growLivingTree(mount, this.palette);
    this.segments = grown.segments;
    this.leaves = grown.leaves;
    this.liveProgress = 0;

    this.paintGround();
  }

  renderFrame(req: RenderFrameRequest): void {
    if (!this.mount) throw new Error("LivingTreeRenderer.renderFrame called before init");
    const progress = req.frameIndex === "final" ? 1 : Math.min(1, req.frameIndex / GROWTH_FRAMES);
    this.paintGround();
    this.paintTree(progress, 0, 1);
  }

  liveFrame(live: LiveFeatures, frameIndex: number): void {
    if (!this.mount) return;
    // The sound grows the tree, paced to the track itself: at the track's
    // average loudness the tree completes as the song ends — louder-than-
    // average passages surge ahead, quiet ones lag, silence still creeps.
    // (Mic input has no known duration; the 30s fallback grows a full tree
    // over roughly half a minute of singing.)
    const duration = Math.max(8, this.mount.dna.summary.durationSeconds || 30);
    const meanRms = Math.max(0.02, this.mount.dna.summary.meanRms);
    this.liveProgress = Math.min(1, this.liveProgress + (live.rms / meanRms) / (duration * 60) + 0.0002);
    const sway = Math.sin(frameIndex * 0.05) * (0.01 + live.rms * 0.3);
    this.paintGround();
    this.paintTree(this.liveProgress, sway, 0.85 + Math.min(0.9, live.rms * 4));
  }

  dispose(): void {
    this.mount = null;
    this.transform = null;
    this.palette = null;
    this.segments = [];
    this.leaves = [];
  }

  // ----------------------------------------------------------------- drawing

  private paintGround(): void {
    const { ctx, width, height } = this.mount!;
    const palette = this.palette!;
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, palette.paper);
    grad.addColorStop(1, palette.background);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    const t = this.transform!;
    ctx.strokeStyle = hsl(0, 0, 100, 0.08);
    ctx.lineWidth = Math.max(0.5, t.len(0.001));
    ctx.beginPath();
    ctx.moveTo(t.x(0.16), t.y(0.9));
    ctx.lineTo(t.x(0.84), t.y(0.9));
    ctx.stroke();
  }

  /** Draws the tree as it stood at `progress` of the song. */
  private paintTree(progress: number, swayPerDepth: number, leafScale: number): void {
    const { ctx } = this.mount!;
    const t = this.transform!;
    const palette = this.palette!;
    ctx.lineCap = "round";

    // Branches — partially-grown segments extend from their base.
    for (const seg of this.segments) {
      if (seg.birth > progress) continue;
      const grownFrac = Math.min(1, (progress - seg.birth) / seg.growDur);
      const angle = seg.angle + swayPerDepth * seg.depth;
      const x2 = seg.x + Math.cos(angle) * seg.length * grownFrac;
      const y2 = seg.y + Math.sin(angle) * seg.length * grownFrac;

      const depthT = seg.depth / MAX_DEPTH;
      const hue = lerpHue(palette.hues[0], palette.hues[1], depthT * 0.6);
      ctx.strokeStyle = hsl(hue, 26 + depthT * 20, 20 + depthT * 22, 0.95);
      // Young wood is thin; it thickens as it finishes growing.
      ctx.lineWidth = Math.max(0.5, t.len(seg.width * (0.5 + grownFrac * 0.5)));
      ctx.beginPath();
      ctx.moveTo(t.x(seg.x), t.y(seg.y));
      ctx.lineTo(t.x(x2), t.y(y2));
      ctx.stroke();
    }

    // Leaves and flowers — pop in with a brief scale-up after birth.
    for (const leaf of this.leaves) {
      if (leaf.birth > progress) continue;
      const seg = this.segments[leaf.seg];
      const segGrown = Math.min(1, (progress - seg.birth) / seg.growDur);
      if (segGrown < leaf.along) continue; // its twig hasn't reached it yet

      const pop = Math.min(1, (progress - leaf.birth) / 0.03);
      const lx = seg.x + Math.cos(seg.angle) * seg.length * leaf.along;
      const ly = seg.y + Math.sin(seg.angle) * seg.length * leaf.along;
      const r = Math.max(0.5, t.len(leaf.size * pop * leafScale));

      if (leaf.flower) {
        // Flowers glow — a beat made permanent.
        const grad = ctx.createRadialGradient(t.x(lx), t.y(ly), 0, t.x(lx), t.y(ly), r * 2.4);
        grad.addColorStop(0, hsl(leaf.hue, 85, 72, 0.9));
        grad.addColorStop(1, hsl(leaf.hue, 85, 60, 0));
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(t.x(lx), t.y(ly), r * 2.4, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Leaves: small ellipses angled off the branch.
        ctx.save();
        ctx.translate(t.x(lx), t.y(ly));
        ctx.rotate(seg.angle + (leaf.side * Math.PI) / 3.2);
        ctx.fillStyle = hsl(leaf.hue, 55, 48, 0.8);
        ctx.beginPath();
        ctx.ellipse(r * 1.1, 0, r * 1.5, r * 0.62, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
  }
}

/**
 * Grows the structure and schedules every birth from the DNA:
 *  - branch depth maps to track time, warped so growth spurts land on the
 *    energetic passages (integral of the energy curve = growth clock)
 *  - onsets birth leaves at that exact moment; beats birth glowing flowers
 *  - pitch -> branch spread, tempo -> forking, volume -> trunk heft
 */
function growLivingTree(mount: RendererMount, palette: Palette): { segments: Segment[]; leaves: Leaf[] } {
  const { dna } = mount;
  const { summary, timeline } = dna;
  const n = timeline.frameCount;

  // Growth clock: cumulative energy, normalized 0-1. A branch "born at" hop
  // h starts growing when the song has delivered that share of its energy —
  // so quiet intros grow slowly and drops explode with limbs.
  const clock = new Float32Array(Math.max(1, n));
  let acc = 0;
  for (let i = 0; i < n; i++) {
    acc += timeline.energy[i] + 0.02; // floor keeps silent stretches moving
    clock[i] = acc;
  }
  const totalClock = acc || 1;
  const birthAt = (tNorm: number): number => {
    if (n === 0) return tNorm;
    const hop = Math.min(n - 1, Math.floor(tNorm * n));
    return clock[hop] / totalClock;
  };

  const pitch = summary.meanPitchHz ?? 220;
  const angleSpread = 0.3 + Math.min(1, Math.max(0, (pitch - 80) / 520)) * 0.45;
  const bpm = summary.bpm ?? 100;
  const threeWayChance = Math.min(0.8, Math.max(0, (bpm - 70) / 140));
  const trunkWidth = 0.012 * (0.6 + Math.min(1.6, summary.meanRms * 6));

  const angleRng = mount.rng.fork("angles");
  const lengthRng = mount.rng.fork("lengths");
  const forkRng = mount.rng.fork("forks");
  const leafRng = mount.rng.fork("leaves");

  const segments: Segment[] = [];
  const stack: Segment[] = [
    { x: 0.5, y: 0.9, angle: -Math.PI / 2, length: 0.14, width: trunkWidth, depth: 0, birth: 0, growDur: 0.08 },
  ];

  while (stack.length > 0 && segments.length < SEGMENT_BUDGET) {
    const seg = stack.pop()!;
    segments.push(seg);
    if (seg.depth >= MAX_DEPTH) continue;

    const x2 = seg.x + Math.cos(seg.angle) * seg.length;
    const y2 = seg.y + Math.sin(seg.angle) * seg.length;
    const childDepthT = (seg.depth + 1) / (MAX_DEPTH + 1);
    const children = forkRng.float() < threeWayChance ? 3 : 2;

    for (let c = 0; c < children; c++) {
      const spreadPos = c / (children - 1) - 0.5;
      // A child starts growing when its parent finishes, anchored to the
      // energy-warped clock at its depth's slice of the song.
      const birth = Math.min(0.97, Math.max(seg.birth + seg.growDur * 0.8, birthAt(childDepthT + forkRng.range(-0.04, 0.04))));
      stack.push({
        x: x2,
        y: y2,
        angle: seg.angle + spreadPos * 2 * angleSpread + angleRng.range(-0.1, 0.1),
        length: seg.length * (0.66 + lengthRng.range(0, 0.14)),
        width: seg.width * 0.66,
        depth: seg.depth + 1,
        birth,
        growDur: 0.05 + lengthRng.range(0, 0.04),
      });
    }
  }

  // Leaves are born on onsets, flowers on beats — each hit rides a twig.
  const leaves: Leaf[] = [];
  const duration = dna.provenance.durationSeconds || 1;
  const twigIndices = segments.map((s, i) => (s.depth >= 5 ? i : -1)).filter((i) => i >= 0);

  if (twigIndices.length > 0) {
    const leafHue = lerpHue(115, palette.hues[1], 0.3); // living green, palette-tinted
    const events = [
      ...dna.events.onsets.map((e) => ({ ...e, flower: false })),
      ...dna.events.beats.map((e) => ({ ...e, flower: true })),
    ].sort((a, b) => a.timeSeconds - b.timeSeconds);

    // Multiple leaves per event, capped overall — busy tracks get lush crowns.
    const perEvent = Math.max(2, Math.min(10, Math.floor(MAX_LEAVES / Math.max(1, events.length))));
    for (const e of events) {
      if (leaves.length >= MAX_LEAVES) break;
      const eventBirth = birthAt(e.timeSeconds / duration);
      for (let k = 0; k < perEvent; k++) {
        const segIdx = twigIndices[leafRng.int(0, twigIndices.length - 1)];
        const seg = segments[segIdx];
        leaves.push({
          seg: segIdx,
          along: leafRng.range(0.3, 1),
          side: leafRng.float() < 0.5 ? -1 : 1,
          size: e.flower ? leafRng.range(0.004, 0.008) : leafRng.range(0.0035, 0.007),
          hue: e.flower ? palette.hues[2] : leafHue + leafRng.range(-14, 14),
          // A leaf can't precede its twig — clamp to the segment's own life.
          birth: Math.min(0.98, Math.max(eventBirth, seg.birth + seg.growDur * leafRng.range(0.5, 1))),
          flower: e.flower,
        });
      }
    }

    // Sparse tracks still leaf out gently across the whole song.
    while (leaves.length < 220 && twigIndices.length > 0) {
      const segIdx = twigIndices[leafRng.int(0, twigIndices.length - 1)];
      const seg = segments[segIdx];
      leaves.push({
        seg: segIdx,
        along: leafRng.range(0.3, 1),
        side: leafRng.float() < 0.5 ? -1 : 1,
        size: leafRng.range(0.0035, 0.007),
        hue: leafHue + leafRng.range(-14, 14),
        birth: Math.min(0.98, seg.birth + seg.growDur + leafRng.range(0, 0.3)),
        flower: false,
      });
    }
  }

  return { segments, leaves };
}

export const livingTreeRendererFactory: RendererFactory = {
  capabilities: CAPABILITIES,
  create: () => new LivingTreeRenderer(),
};
