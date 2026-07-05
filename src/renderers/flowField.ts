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
  id: "flow-field",
  version: 1,
  displayName: "Flow Field",
  contextKind: "2d",
  determinism: "bit-exact",
  supportsLive: true,
};

const PARTICLE_COUNT = 350;
const TOTAL_STEPS = 260;
const STEP_LENGTH = 0.0018; // in normalized-space units
const STROKE_ALPHA = 0.14;

interface Particle {
  x: number;
  y: number;
  hue: number;
}

class FlowFieldRenderer implements SoundscapeRenderer {
  readonly capabilities = CAPABILITIES;

  private mount: RendererMount | null = null;
  private transform: Transform | null = null;
  private noise2D: ((x: number, y: number) => number) | null = null;
  private particles: Particle[] = [];

  init(mount: RendererMount): void {
    this.mount = mount;
    this.transform = createTransform(mount.width, mount.height);
    this.noise2D = mount.noise.createSimplex2D("field");

    const placementRng = mount.rng.fork("particles");
    const colorRng = mount.rng.fork("color");
    this.particles = Array.from({ length: PARTICLE_COUNT }, () => ({
      x: placementRng.float(),
      y: placementRng.float(),
      hue: colorRng.range(0, 360),
    }));

    // Base coat so accumulated strokes read as ink on paper, not on transparency.
    mount.ctx.fillStyle = "#0b0b10";
    mount.ctx.fillRect(0, 0, mount.width, mount.height);
  }

  liveFrame(live: LiveFeatures, frameIndex: number): void {
    // Cosmetic only: reuses the same particle set but is driven by live,
    // non-deterministic AnalyserNode data — never contributes to the final
    // artwork (see determinism contract rule 7).
    this.step(frameIndex, live.rms, live.rms * 4);
  }

  renderFrame(req: RenderFrameRequest): void {
    if (!this.mount) throw new Error("FlowFieldRenderer.renderFrame called before init");
    if (req.frameIndex === "final") {
      for (let i = 0; i < TOTAL_STEPS; i++) this.stepFromDNA(i);
      return;
    }
    this.stepFromDNA(req.frameIndex);
  }

  dispose(): void {
    this.mount = null;
    this.transform = null;
    this.noise2D = null;
    this.particles = [];
  }

  /** Deterministic step: audio-driven inputs come only from the frozen VisualDNA. */
  private stepFromDNA(stepIndex: number): void {
    const dna = this.mount!.dna;
    const frameCount = dna.timeline.frameCount;
    const hopIndex = frameCount > 0 ? Math.min(frameCount - 1, Math.floor((stepIndex / TOTAL_STEPS) * frameCount)) : 0;
    const energy = frameCount > 0 ? dna.timeline.energy[hopIndex] : 0;
    const centroid = frameCount > 0 ? dna.timeline.spectralCentroid[hopIndex] : 0;
    this.step(stepIndex, energy, centroid);
  }

  private step(stepIndex: number, energyLike: number, centroidLike: number): void {
    const { ctx } = this.mount!;
    const t = this.transform!;
    const noise = this.noise2D!;
    const noiseScale = 2 + centroidLike * 0.01;
    const speed = STEP_LENGTH * (1 + energyLike * 6);
    const timeOffset = stepIndex * 0.01;

    for (const p of this.particles) {
      const angle = noise(p.x * noiseScale, p.y * noiseScale + timeOffset) * Math.PI * 2;
      const nx = p.x + Math.cos(angle) * speed;
      const ny = p.y + Math.sin(angle) * speed;

      ctx.strokeStyle = hsl(p.hue, 75, 60, STROKE_ALPHA);
      ctx.lineWidth = Math.max(1, t.len(0.0012));
      ctx.beginPath();
      ctx.moveTo(t.x(p.x), t.y(p.y));
      ctx.lineTo(t.x(nx), t.y(ny));
      ctx.stroke();

      p.x = wrap(nx);
      p.y = wrap(ny);
    }
  }
}

function wrap(v: number): number {
  if (v < 0) return v + 1;
  if (v > 1) return v - 1;
  return v;
}

export const flowFieldRendererFactory: RendererFactory = {
  capabilities: CAPABILITIES,
  create: () => new FlowFieldRenderer(),
};
