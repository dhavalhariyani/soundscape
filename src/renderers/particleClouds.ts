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
import type { SeededRng } from "../determinism/prng";

const CAPABILITIES: RendererCapabilities = {
  id: "particle-clouds",
  version: 1,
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

  init(mount: RendererMount): void {
    this.mount = mount;
    this.transform = createTransform(mount.width, mount.height);
    this.emitters = deriveEmitters(mount);
    this.particles = [];
    this.spawnRng = mount.rng.fork("spawn");

    mount.ctx.fillStyle = "#0a0a0e";
    mount.ctx.fillRect(0, 0, mount.width, mount.height);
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

    // Advance and draw; drop dead particles.
    const alive: Particle[] = [];
    for (const p of this.particles) {
      p.x += p.vx;
      p.y += p.vy;
      p.life++;
      if (p.life >= p.maxLife || p.x < -0.05 || p.x > 1.05 || p.y < -0.05 || p.y > 1.05) continue;

      const emitter = this.emitters[p.emitterIdx];
      const fade = 1 - p.life / p.maxLife;
      ctx.fillStyle = hsl(emitter.hue, 80, 60, 0.55 * fade);
      ctx.beginPath();
      ctx.arc(t.x(p.x), t.y(p.y), Math.max(0.6, t.len(emitter.size * fade)), 0, Math.PI * 2);
      ctx.fill();
      alive.push(p);
    }
    // Cap total particle count to keep step cost bounded on long tracks.
    this.particles = alive.length > 6000 ? alive.slice(alive.length - 6000) : alive;
  }
}

function deriveEmitters(mount: RendererMount): Emitter[] {
  const originRng = mount.rng.fork("origins");
  const colorRng = mount.rng.fork("color");
  const bands = mount.dna.timeline.bandEnergies;
  const bandCount = bands.length || 1;

  return Array.from({ length: bandCount }, (_, i) => {
    const meanEnergy = meanOf(bands[i]);
    // i=0 is the lowest band (bass -> dense/slow "clouds"); higher i -> sparse/fast "sparks".
    const frac = i / Math.max(1, bandCount - 1);
    return {
      originX: originRng.range(0.2, 0.8),
      originY: originRng.range(0.2, 0.8),
      hue: colorRng.range(0, 360),
      speed: 0.001 + frac * 0.01,
      size: 0.02 - frac * 0.014,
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
