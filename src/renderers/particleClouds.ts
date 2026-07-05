import { createTransform, type Transform } from "./shared/transform";
import { createPalette, hueFromChroma, type Palette } from "./shared/palette";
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
  id: "particle-clouds",
  version: 2,
  displayName: "Particle Clouds",
  contextKind: "2d",
  determinism: "bit-exact",
  supportsLive: true,
};

const TOTAL_STEPS = 300;

interface Emitter {
  originX: number;
  originY: number;
  hue: number;
  /** Lower bands emit slow, dense, large "cloud" particles; higher bands emit fast sparse "sparks". */
  speed: number;
  size: number;
  spawnRate: number;
  meanEnergy: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  emitterIdx: number;
}

class ParticleCloudsRenderer implements SoundscapeRenderer {
  readonly capabilities = CAPABILITIES;

  private mount: RendererMount | null = null;
  private transform: Transform | null = null;
  private emitters: Emitter[] = [];
  private particles: Particle[] = [];
  private spawnRng: SeededRng | null = null;
  private palette: Palette | null = null;
  /** CanvasGradient objects are cheap to reuse but costly to allocate — with
   *  up to 6000 live particles across 300 steps, creating one per particle
   *  per frame would mean millions of allocations for a single final render.
   *  Cache by (hue, radius) bucket; the per-particle fade is applied via
   *  globalAlpha at fill time instead of baking it into the gradient. */
  private gradientCache = new Map<string, CanvasGradient>();

  init(mount: RendererMount): void {
    this.mount = mount;
    this.transform = createTransform(mount.width, mount.height);
    const baseHue = hueFromChroma(mount.dna.summary.dominantChroma) + mount.rng.fork("hue").range(-15, 15);
    this.palette = createPalette(mount.rng.fork("color"), baseHue);
    this.emitters = deriveEmitters(mount, this.palette);
    this.particles = [];
    this.spawnRng = mount.rng.fork("spawn");

    const { ctx, width, height } = mount;
    const grad = ctx.createRadialGradient(width / 2, height / 2, 0, width / 2, height / 2, Math.max(width, height) * 0.75);
    grad.addColorStop(0, this.palette.paper);
    grad.addColorStop(1, this.palette.background);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  }

  liveFrame(live: LiveFeatures, frameIndex: number): void {
    const bandLevels = binFrequencies(live.frequency, this.emitters.length);
    this.step(frameIndex, bandLevels);
  }

  renderFrame(req: RenderFrameRequest): void {
    if (!this.mount) throw new Error("ParticleCloudsRenderer.renderFrame called before init");
    if (req.frameIndex === "final") {
      for (let i = 0; i < TOTAL_STEPS; i++) this.stepFromDNA(i);
      return;
    }
    this.stepFromDNA(req.frameIndex);
  }

  dispose(): void {
    this.mount = null;
    this.transform = null;
    this.emitters = [];
    this.particles = [];
    this.spawnRng = null;
    this.palette = null;
    this.gradientCache.clear();
  }

  private stepFromDNA(stepIndex: number): void {
    const dna = this.mount!.dna;
    const frameCount = dna.timeline.frameCount;
    const hopIndex =
      frameCount > 0 ? Math.min(frameCount - 1, Math.floor((stepIndex / TOTAL_STEPS) * frameCount)) : 0;
    const bandLevels = this.emitters.map((_, i) =>
      frameCount > 0 && dna.timeline.bandEnergies[i] ? dna.timeline.bandEnergies[i][hopIndex] : 0,
    );
    this.step(stepIndex, bandLevels);
  }

  private step(_stepIndex: number, bandLevels: number[]): void {
    const { ctx } = this.mount!;
    const t = this.transform!;
    const rng = this.spawnRng!;

    // Spawn new particles per emitter, scaled by this step's band level.
    // bandLevels from the DNA timeline are raw FFT-amplitude sums (unbounded
    // scale, not normalized to [0,1] like the live path's binFrequencies),
    // so clamp hard here — otherwise a loud band can spawn an unbounded
    // number of particles per step and stall the render.
    const MAX_SPAWN_PER_EMITTER_PER_STEP = 25;
    this.emitters.forEach((emitter, i) => {
      const level = Math.min(1, (bandLevels[i] ?? 0) / 5);
      const toSpawn = Math.min(
        MAX_SPAWN_PER_EMITTER_PER_STEP,
        Math.round(emitter.spawnRate * (1 + level * 20)),
      );
      for (let k = 0; k < toSpawn; k++) {
        const angle = rng.range(0, Math.PI * 2);
        this.particles.push({
          x: emitter.originX,
          y: emitter.originY,
          vx: Math.cos(angle) * emitter.speed,
          vy: Math.sin(angle) * emitter.speed,
          life: 0,
          maxLife: rng.range(20, 60),
          emitterIdx: i,
        });
      }
    });

    // Advance and draw as soft glow blobs; drop dead particles. Additive
    // ("lighter") blending is intentionally NOT used here — with thousands
    // of overlapping particles it saturates whole regions to solid white
    // within a few dozen steps, destroying seed-dependent color entirely
    // (this is exactly what broke Flow Field's determinism before it was
    // switched to plain alpha blending — same failure mode applies here).
    const alive: Particle[] = [];
    for (const p of this.particles) {
      p.x += p.vx;
      p.y += p.vy;
      p.life++;
      if (p.life >= p.maxLife || p.x < -0.05 || p.x > 1.05 || p.y < -0.05 || p.y > 1.05) continue;

      const emitter = this.emitters[p.emitterIdx];
      const fade = 1 - p.life / p.maxLife;
      const radiusPx = Math.max(1.2, t.len(emitter.size * (0.6 + fade * 0.6)));

      // Gradient coordinates are baked in at creation time, so a cached
      // gradient is defined at the origin and the context is translated to
      // the particle's position for each fill — this is what lets one
      // cached CanvasGradient serve every particle sharing its (hue, radius
      // bucket), instead of allocating a new gradient per particle.
      ctx.save();
      ctx.translate(t.x(p.x), t.y(p.y));
      ctx.globalAlpha = fade;
      ctx.fillStyle = this.glowGradient(ctx, emitter.hue, radiusPx);
      ctx.beginPath();
      ctx.arc(0, 0, radiusPx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      alive.push(p);
    }
    // Cap total particle count to keep step cost bounded on long tracks.
    this.particles = alive.length > 6000 ? alive.slice(alive.length - 6000) : alive;
  }

  /** Cached by (hue, radius) bucket — coordinates are relative to the origin; callers translate the context before filling. */
  private glowGradient(ctx: CanvasRenderingContext2D, hue: number, radiusPx: number): CanvasGradient {
    const radiusBucket = Math.max(1, Math.round(radiusPx));
    const hueBucket = Math.round(hue) % 360;
    const key = `${hueBucket}:${radiusBucket}`;
    let grad = this.gradientCache.get(key);
    if (grad) return grad;

    grad = ctx.createRadialGradient(0, 0, 0, 0, 0, radiusBucket);
    grad.addColorStop(0, `hsla(${hueBucket}, 90%, 72%, 0.85)`);
    grad.addColorStop(0.45, `hsla(${hueBucket}, 85%, 58%, 0.4)`);
    grad.addColorStop(1, `hsla(${hueBucket}, 85%, 50%, 0)`);
    this.gradientCache.set(key, grad);
    return grad;
  }
}

function deriveEmitters(mount: RendererMount, palette: Palette): Emitter[] {
  const originRng = mount.rng.fork("origins");
  const bands = mount.dna.timeline.bandEnergies;
  const bandCount = bands.length || 1;

  return Array.from({ length: bandCount }, (_, i) => {
    const meanEnergy = meanOf(bands[i]);
    // i=0 is the lowest band (bass -> dense/slow "clouds"); higher i -> sparse/fast "sparks".
    const frac = i / Math.max(1, bandCount - 1);
    return {
      originX: originRng.range(0.2, 0.8),
      originY: originRng.range(0.2, 0.8),
      hue: palette.hues[i % palette.hues.length],
      speed: 0.001 + frac * 0.01,
      size: 0.024 - frac * 0.015,
      spawnRate: 0.3 + meanEnergy * 8,
      meanEnergy,
    };
  });
}

function meanOf(arr: Float32Array | undefined): number {
  if (!arr || arr.length === 0) return 0;
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i];
  return s / arr.length;
}

/** Downsamples a live frequency-bin snapshot into `bandCount` levels in [0,1]. */
function binFrequencies(frequency: Uint8Array, bandCount: number): number[] {
  const binsPerBand = Math.max(1, Math.floor(frequency.length / bandCount));
  const levels: number[] = [];
  for (let b = 0; b < bandCount; b++) {
    let sum = 0;
    const start = b * binsPerBand;
    const end = Math.min(frequency.length, start + binsPerBand);
    for (let i = start; i < end; i++) sum += frequency[i];
    levels.push(end > start ? sum / (end - start) / 255 : 0);
  }
  return levels;
}

export const particleCloudsRendererFactory: RendererFactory = {
  capabilities: CAPABILITIES,
  create: () => new ParticleCloudsRenderer(),
};
