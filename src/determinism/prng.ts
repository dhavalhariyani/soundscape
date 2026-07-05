import { cyrb128 } from "./cyrb128";
import { sfc32 } from "./sfc32";

/**
 * Seeded random source. Renderers must never reach for Math.random() —
 * this is the only sanctioned source of randomness, always derived from
 * the resolved artwork seed. Use .fork(label) to get an independent
 * sub-stream for an unrelated concern (e.g. particle placement vs. color
 * jitter) so future draw-order changes in one concern can't perturb another.
 */
export class SeededRng {
  private readonly baseSeed: string;
  private readonly next: () => number;

  constructor(seed: string) {
    this.baseSeed = seed;
    const [a, b, c, d] = cyrb128(seed);
    this.next = sfc32(a, b, c, d);
  }

  /** Float in [0, 1). */
  float(): number {
    return this.next();
  }

  /** Float in [min, max). */
  range(min: number, max: number): number {
    return min + this.float() * (max - min);
  }

  /** Integer in [min, max] inclusive. */
  int(min: number, max: number): number {
    return Math.floor(this.range(min, max + 1));
  }

  pick<T>(arr: readonly T[]): T {
    return arr[this.int(0, arr.length - 1)];
  }

  chance(p: number): boolean {
    return this.float() < p;
  }

  /** Independent sub-stream derived from this stream's seed + a label. */
  fork(label: string): SeededRng {
    return new SeededRng(`${this.baseSeed}|${label}`);
  }
}
