import { createTransform, type Transform } from "./shared/transform";
import { createPalette, hueFromChroma, hsl, type Palette } from "./shared/palette";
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
  version: 3,
  displayName: "Flow Field",
  contextKind: "2d",
  determinism: "bit-exact",
  supportsLive: true,
};

// Fewer, bolder strands read as visible flowing brushwork; the earlier
// higher count + low alpha averaged into a flat pastel haze with no
// negative space — the opposite of what a "flow field painting" should be.
const PARTICLE_COUNT = 160;
const TOTAL_STEPS = 260;
const STEP_LENGTH = 0.0016; // in normalized-space units

interface Particle {
  x: number;
  y: number;
  hue: number;
  weight: number; // relative stroke thickness/opacity, gives the piece depth
}

class FlowFieldRenderer implements SoundscapeRenderer {
  readonly capabilities = CAPABILITIES;

  private mount: RendererMount | null = null;
  private transform: Transform | null = null;
  private noise2D: ((x: number, y: number) => number) | null = null;
  private particles: Particle[] = [];
  private palette: Palette | null = null;

  init(mount: RendererMount): void {
    this.mount = mount;
    this.transform = createTransform(mount.width, mount.height);
    this.noise2D = mount.noise.createSimplex2D("field");

    const baseHue = hueFromChroma(mount.dna.summary.dominantChroma) + mount.rng.fork("hue").range(-15, 15);
    this.palette = createPalette(mount.rng.fork("color"), baseHue);

    const placementRng = mount.rng.fork("particles");
    const weightRng = mount.rng.fork("weight");
    const hues = this.palette.hues;
    this.particles = Array.from({ length: PARTICLE_COUNT }, (_, i) => ({
      x: placementRng.float(),
      y: placementRng.float(),
      hue: hues[i % hues.length] + placementRng.range(-8, 8),
      weight: weightRng.range(0.4, 1.4),
    }));

    // Deep radial ground so accumulated ink strokes read with depth, not on flat black.
    const { ctx, width, height } = mount;
    const grad = ctx.createRadialGradient(width / 2, height / 2, 0, width / 2, height / 2, Math.max(width, height) * 0.72);
    grad.addColorStop(0, this.palette.paper);
    grad.addColorStop(1, this.palette.background);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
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
      this.vignette();
      return;
    }
    this.stepFromDNA(req.frameIndex);
  }

  dispose(): void {
    this.mount = null;
    this.transform = null;
    this.noise2D = null;
    this.particles = [];
    this.palette = null;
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
    // Lower noise frequency -> larger, sweeping currents instead of jittery
    // fine-grained turbulence; this is what makes individual strands read
    // as deliberate brush gestures rather than woven static.
    const noiseScale = 1.0 + centroidLike * 0.005;
    const speed = STEP_LENGTH * (1 + energyLike * 4);
    const timeOffset = stepIndex * 0.009;

    // Plain alpha blending (not additive "lighter"): translucent strokes
    // layered over hundreds of steps still converge toward a rich blended
    // color field this way. Additive blending was tried and rejected — with
    // this many overlapping strokes it saturates the whole canvas to white
    // within a few dozen steps, destroying all seed/hue variation.
    for (const p of this.particles) {
      const angle = noise(p.x * noiseScale, p.y * noiseScale + timeOffset) * Math.PI * 2;
      const nx = p.x + Math.cos(angle) * speed;
      const ny = p.y + Math.sin(angle) * speed;

      // Fewer, more saturated/darker strokes hold their color instead of
      // washing toward gray-pink as they layer — depth comes from value
      // contrast against the dark ground, not from covering every pixel.
      const alpha = 0.10 + Math.min(0.24, energyLike * 0.5) * p.weight;
      ctx.strokeStyle = hsl(p.hue, 82, 48, alpha);
      ctx.lineWidth = Math.max(0.8, t.len(0.0013 * p.weight));
      ctx.beginPath();
      ctx.moveTo(t.x(p.x), t.y(p.y));
      ctx.lineTo(t.x(nx), t.y(ny));
      ctx.stroke();

      p.x = wrap(nx);
      p.y = wrap(ny);
    }
  }

  /** Soft edge darkening so the piece reads as a framed print, not a flat tile. */
  private vignette(): void {
    const { ctx, width, height } = this.mount!;
    const grad = ctx.createRadialGradient(
      width / 2,
      height / 2,
      Math.max(width, height) * 0.35,
      width / 2,
      height / 2,
      Math.max(width, height) * 0.75,
    );
    grad.addColorStop(0, "rgba(0,0,0,0)");
    grad.addColorStop(1, "rgba(0,0,0,0.45)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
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
