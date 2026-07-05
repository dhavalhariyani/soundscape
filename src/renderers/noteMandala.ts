import { createTransform, type Transform } from "./shared/transform";
import { createPalette, hsl, type Palette } from "./shared/palette";
import type {
  LiveFeatures,
  RenderFrameRequest,
  RendererCapabilities,
  RendererFactory,
  RendererMount,
  SoundscapeRenderer,
} from "./contract";

const CAPABILITIES: RendererCapabilities = {
  id: "note-mandala",
  version: 2,
  displayName: "Note Mandala",
  contextKind: "2d",
  determinism: "bit-exact",
  supportsLive: true,
};

/**
 * Every pitch class has a FIXED glyph and a FIXED hue — the musical alphabet
 * of this renderer. C is always a circle in red, F is always a five-pointed
 * star in green, and so on around the wheel. The composition is a classic
 * mandala: perfect radial symmetry, notes arranged as concentric rings that
 * unfold from the center outward in the order the melody introduces them.
 */
type GlyphKind = "ring" | "polygon" | "star" | "rose";

interface Glyph {
  kind: GlyphKind;
  /** polygon: vertex count · star: point count · rose: petal parameter k. */
  n: number;
  /** star only: connect every skip-th vertex ({n/skip} star polygon). */
  skip?: number;
}

const NOTE_GLYPHS: Glyph[] = [
  { kind: "ring", n: 1 },            // C
  { kind: "rose", n: 3 },            // C♯
  { kind: "polygon", n: 3 },         // D
  { kind: "rose", n: 2 },            // E♭  (4 petals)
  { kind: "polygon", n: 4 },         // E
  { kind: "star", n: 5, skip: 2 },   // F
  { kind: "rose", n: 6 },            // F♯
  { kind: "polygon", n: 5 },         // G
  { kind: "star", n: 7, skip: 2 },   // A♭
  { kind: "polygon", n: 6 },         // A
  { kind: "rose", n: 4 },            // B♭  (8 petals)
  { kind: "star", n: 9, skip: 4 },   // B
];

/** Fixed hue per pitch class — one full walk around the color wheel per octave. */
function noteHue(pitchClass: number): number {
  return (pitchClass / 12) * 360;
}

const SYMMETRY = 12; // 12-fold — one axis per pitch class of the chromatic wheel
const INNER_RADIUS = 0.1;
const OUTER_RADIUS = 0.38;
const MAX_RINGS = 7;

/** One drawn note: a voiced run of hops sharing a pitch class. */
interface NoteEvent {
  pitchClass: number;
  tNorm: number;
  weight: number;
  octave: number;
}

/** One concentric ring of the mandala — a note repeated SYMMETRY times. */
interface MandalaRing {
  pitchClass: number;
  radius: number;
  glyphSize: number;
  /** Half-step angular offset on alternating rings interlocks them visually. */
  phase: number;
}

class NoteMandalaRenderer implements SoundscapeRenderer {
  readonly capabilities = CAPABILITIES;

  private mount: RendererMount | null = null;
  private transform: Transform | null = null;
  private palette: Palette | null = null;
  private rings: MandalaRing[] = [];
  private rotOffset = 0;

  // live-mode drawing state (cosmetic path only)
  private liveRingCount = 0;
  private liveLastPc: number | null = null;
  private livePcStreak = 0;
  private liveCooldown = 0;

  init(mount: RendererMount): void {
    this.mount = mount;
    this.transform = createTransform(mount.width, mount.height);

    const baseHue = noteHue(mount.dna.summary.dominantChroma) + mount.rng.fork("hue").range(-15, 15);
    this.palette = createPalette(mount.rng.fork("color"), baseHue);
    this.rotOffset = mount.rng.fork("rotation").range(0, Math.PI * 2);

    this.rings = buildRings(extractNoteEvents(mount.dna));

    this.liveRingCount = 0;
    this.liveLastPc = null;
    this.livePcStreak = 0;
    this.liveCooldown = 0;

    this.paintGround();
  }

  renderFrame(req: RenderFrameRequest): void {
    if (!this.mount) throw new Error("NoteMandalaRenderer.renderFrame called before init");
    if (req.frameIndex !== "final" && req.frameIndex !== 0) return; // static piece
    this.paintGround();
    this.paintLotusBackdrop();
    for (let i = 0; i < this.rings.length; i++) {
      const ring = this.rings[i];
      if (i > 0) this.paintBeadRing((this.rings[i - 1].radius + ring.radius) / 2);
      this.paintGlyphRing(ring);
    }
    this.paintBorder();
    this.paintCenterEmblem();
  }

  liveFrame(live: LiveFeatures, _frameIndex: number): void {
    if (!this.mount) return;
    if (this.liveCooldown > 0) this.liveCooldown--;

    const pitchHz = detectPitch(live.amplitude, live.sampleRate);
    if (pitchHz === null || live.rms < 0.01) {
      this.livePcStreak = 0;
      this.liveLastPc = null;
      return;
    }

    const midi = 69 + 12 * Math.log2(pitchHz / 440);
    const pc = ((Math.round(midi) % 12) + 12) % 12;

    // Stability gate: a note must hold for a few frames before it blooms,
    // and a sustained note blooms only once until it changes or a short
    // cooldown allows a re-articulation.
    if (pc === this.liveLastPc) {
      this.livePcStreak++;
    } else {
      this.liveLastPc = pc;
      this.livePcStreak = 1;
    }
    if (this.livePcStreak !== 3 || this.liveCooldown !== 0) return;
    this.liveCooldown = 20;

    // Each sung note becomes the next concentric ring, blooming outward.
    // Once the mandala is full it keeps layering with a small angular
    // drift, so a long performance grows dense and intricate.
    const i = this.liveRingCount++;
    const ringStep = (OUTER_RADIUS - INNER_RADIUS) / 6;
    const radius = INNER_RADIUS + (i % 7) * ringStep;
    const phase = (i % 2) * (Math.PI / SYMMETRY) + Math.floor(i / 7) * 0.09;
    const size = Math.min(0.05, ((Math.PI * 2 * radius) / SYMMETRY) * 0.4 * (0.8 + live.rms * 2));
    this.paintGlyphRing({ pitchClass: pc, radius, glyphSize: size, phase });
    if (i === 0) this.paintBorder();
  }

  dispose(): void {
    this.mount = null;
    this.transform = null;
    this.palette = null;
    this.rings = [];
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

  /** Soft lotus-petal layer behind everything — the classic mandala backdrop. */
  private paintLotusBackdrop(): void {
    const { ctx, dna } = this.mount!;
    const t = this.transform!;
    const hue = noteHue(dna.summary.dominantChroma);
    const cx = t.x(0.5);
    const cy = t.y(0.5);
    const tip = t.len(OUTER_RADIUS + 0.06);
    const waist = t.len((OUTER_RADIUS + 0.06) * 0.45);

    for (let p = 0; p < SYMMETRY; p++) {
      const a = this.rotOffset + (p / SYMMETRY) * Math.PI * 2;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(a);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(waist * 0.55, waist * 0.5, tip, 0);
      ctx.quadraticCurveTo(waist * 0.55, -waist * 0.5, 0, 0);
      ctx.closePath();
      ctx.fillStyle = hsl(hue, 45, 40, 0.05);
      ctx.fill();
      ctx.strokeStyle = hsl(hue, 50, 62, 0.14);
      ctx.lineWidth = Math.max(0.5, t.len(0.0008));
      ctx.stroke();
      ctx.restore();
    }
  }

  /** A ring of one note's glyph repeated SYMMETRY times — the mandala's core move. */
  private paintGlyphRing(ring: MandalaRing): void {
    for (let k = 0; k < SYMMETRY; k++) {
      const angle = this.rotOffset + ring.phase + (k / SYMMETRY) * Math.PI * 2;
      const pos = { x: 0.5 + Math.cos(angle) * ring.radius, y: 0.5 + Math.sin(angle) * ring.radius };
      this.stampGlyph(pos, ring.pitchClass, ring.glyphSize, angle + Math.PI / 2);
    }
    // Thin guide circle under the glyphs keeps the ring reading as one band.
    const { ctx } = this.mount!;
    const t = this.transform!;
    ctx.strokeStyle = hsl(noteHue(ring.pitchClass), 55, 60, 0.18);
    ctx.lineWidth = Math.max(0.4, t.len(0.0006));
    ctx.beginPath();
    ctx.arc(t.x(0.5), t.y(0.5), t.len(ring.radius), 0, Math.PI * 2);
    ctx.stroke();
  }

  /** Small beads between glyph rings — classic mandala filigree. */
  private paintBeadRing(radius: number): void {
    const { ctx } = this.mount!;
    const t = this.transform!;
    const count = SYMMETRY * 2;
    ctx.fillStyle = hsl(0, 0, 100, 0.28);
    for (let k = 0; k < count; k++) {
      const angle = this.rotOffset + Math.PI / count + (k / count) * Math.PI * 2;
      ctx.beginPath();
      ctx.arc(t.x(0.5 + Math.cos(angle) * radius), t.y(0.5 + Math.sin(angle) * radius), Math.max(0.6, t.len(0.0035)), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /** Double-circle outer border with a bead crown — closes the composition. */
  private paintBorder(): void {
    const { ctx } = this.mount!;
    const t = this.transform!;
    const r1 = t.len(OUTER_RADIUS + 0.045);
    const r2 = t.len(OUTER_RADIUS + 0.06);
    ctx.strokeStyle = hsl(0, 0, 100, 0.22);
    ctx.lineWidth = Math.max(0.6, t.len(0.0012));
    ctx.beginPath();
    ctx.arc(t.x(0.5), t.y(0.5), r1, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = Math.max(0.4, t.len(0.0006));
    ctx.beginPath();
    ctx.arc(t.x(0.5), t.y(0.5), r2, 0, Math.PI * 2);
    ctx.stroke();
  }

  private paintCenterEmblem(): void {
    const dna = this.mount!.dna;
    const pc = dna.summary.dominantChroma;
    // The key of the piece sits at the heart, ringed by a small halo.
    this.stampGlyph({ x: 0.5, y: 0.5 }, pc, 0.05, this.rotOffset);
    const { ctx } = this.mount!;
    const t = this.transform!;
    ctx.strokeStyle = hsl(noteHue(pc), 70, 70, 0.5);
    ctx.lineWidth = Math.max(0.5, t.len(0.001));
    ctx.beginPath();
    ctx.arc(t.x(0.5), t.y(0.5), t.len(0.068), 0, Math.PI * 2);
    ctx.stroke();
  }

  private stampGlyph(pos: { x: number; y: number }, pitchClass: number, size: number, rotation: number): void {
    const { ctx } = this.mount!;
    const t = this.transform!;
    const glyph = NOTE_GLYPHS[pitchClass % 12];
    const hue = noteHue(pitchClass);
    const r = t.len(size);

    ctx.save();
    ctx.translate(t.x(pos.x), t.y(pos.y));
    ctx.rotate(rotation);

    tracePath(ctx, glyph, r);
    ctx.fillStyle = hsl(hue, 85, 60, 0.1);
    ctx.fill();
    ctx.strokeStyle = hsl(hue, 80, 64, 0.9);
    ctx.lineWidth = Math.max(0.7, t.len(0.0016));
    ctx.stroke();

    // Inner echo at 55% size — gives every glyph a mandala-like double line.
    tracePath(ctx, glyph, r * 0.55);
    ctx.strokeStyle = hsl(hue, 70, 74, 0.5);
    ctx.lineWidth = Math.max(0.5, t.len(0.0009));
    ctx.stroke();

    ctx.restore();
  }
}

/**
 * Aggregates note events into at most MAX_RINGS concentric rings: one ring
 * per distinct pitch class, ordered center-out by when the melody first
 * introduces each note, sized by how prominent the note is in the track.
 */
function buildRings(events: NoteEvent[]): MandalaRing[] {
  if (events.length === 0) return [];

  const byPc = new Map<number, { weight: number; firstT: number }>();
  for (const e of events) {
    const agg = byPc.get(e.pitchClass);
    if (agg) {
      agg.weight += e.weight;
      agg.firstT = Math.min(agg.firstT, e.tNorm);
    } else {
      byPc.set(e.pitchClass, { weight: e.weight, firstT: e.tNorm });
    }
  }

  const ranked = [...byPc.entries()]
    .sort((a, b) => b[1].weight - a[1].weight)
    .slice(0, MAX_RINGS)
    .sort((a, b) => a[1].firstT - b[1].firstT); // center-out in melodic order

  const maxWeight = Math.max(...ranked.map(([, v]) => v.weight));
  const count = ranked.length;

  return ranked.map(([pc, v], i) => {
    const radius = count === 1 ? (INNER_RADIUS + OUTER_RADIUS) / 2 : INNER_RADIUS + (i / (count - 1)) * (OUTER_RADIUS - INNER_RADIUS);
    // Fit glyphs to the ring's circumference; prominent notes draw larger.
    const fit = ((Math.PI * 2 * radius) / SYMMETRY) * 0.46;
    const prominence = 0.7 + (v.weight / maxWeight) * 0.5;
    return {
      pitchClass: pc,
      radius,
      glyphSize: Math.min(0.055, fit * prominence),
      phase: (i % 2) * (Math.PI / SYMMETRY),
    };
  });
}

/**
 * Walks the DNA timeline and groups consecutive voiced hops with the same
 * pitch class into note events. Falls back to per-hop chroma argmax when the
 * track has too little confident monophonic pitch (chords, percussion,
 * ambient) — every track gets a mandala either way.
 */
function extractNoteEvents(dna: { timeline: { frameCount: number; rms: Float32Array; pitchHz: Float32Array; pitchClarity: Float32Array; chroma: Float32Array[] } }): NoteEvent[] {
  const { frameCount, rms, pitchHz, pitchClarity, chroma } = dna.timeline;
  if (frameCount === 0) return [];

  const pitched = collectRuns(frameCount, (hop) => {
    if (pitchClarity[hop] < 0.6 || pitchHz[hop] <= 0 || rms[hop] < 0.01) return null;
    const midi = 69 + 12 * Math.log2(pitchHz[hop] / 440);
    return { pc: ((Math.round(midi) % 12) + 12) % 12, octave: Math.floor(Math.round(midi) / 12) - 1 };
  }, rms, frameCount);

  // Confident pitch on a reasonable share of the track -> trust it.
  if (pitched.length >= 4) return pitched;

  const fromChroma = collectRuns(frameCount, (hop) => {
    if (rms[hop] < 0.01 || chroma.length < 12) return null;
    let best = 0;
    let bestVal = -Infinity;
    for (let k = 0; k < 12; k++) {
      const v = chroma[k][hop];
      if (v > bestVal) {
        bestVal = v;
        best = k;
      }
    }
    return bestVal > 0 ? { pc: best, octave: 3 } : null;
  }, rms, frameCount);

  return fromChroma.length > 0 ? fromChroma : pitched;
}

function collectRuns(
  frameCount: number,
  classify: (hop: number) => { pc: number; octave: number } | null,
  rms: Float32Array,
  total: number,
): NoteEvent[] {
  const events: NoteEvent[] = [];
  let current: { pc: number; octave: number; start: number; len: number; rmsSum: number } | null = null;

  const flush = () => {
    if (current && current.len >= 2) {
      events.push({
        pitchClass: current.pc,
        tNorm: (current.start + current.len / 2) / total,
        weight: Math.min(1.5, (current.len / 20) * 0.6 + (current.rmsSum / current.len) * 4),
        octave: current.octave,
      });
    }
    current = null;
  };

  for (let hop = 0; hop < frameCount; hop++) {
    const note = classify(hop);
    if (!note) {
      flush();
      continue;
    }
    if (current && current.pc === note.pc) {
      current.len++;
      current.rmsSum += rms[hop];
    } else {
      flush();
      current = { pc: note.pc, octave: note.octave, start: hop, len: 1, rmsSum: rms[hop] };
    }
  }
  flush();
  return events;
}

/** Traces (but does not stroke/fill) a glyph outline centered on the origin. */
function tracePath(ctx: CanvasRenderingContext2D, glyph: Glyph, r: number): void {
  ctx.beginPath();
  switch (glyph.kind) {
    case "ring":
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      break;
    case "polygon":
      for (let v = 0; v <= glyph.n; v++) {
        const a = -Math.PI / 2 + (v / glyph.n) * Math.PI * 2;
        const x = Math.cos(a) * r;
        const y = Math.sin(a) * r;
        if (v === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      break;
    case "star": {
      const skip = glyph.skip ?? 2;
      for (let v = 0; v <= glyph.n; v++) {
        const a = -Math.PI / 2 + ((v * skip) % glyph.n) * ((Math.PI * 2) / glyph.n);
        const x = Math.cos(a) * r;
        const y = Math.sin(a) * r;
        if (v === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      break;
    }
    case "rose": {
      const steps = 96;
      for (let s = 0; s <= steps; s++) {
        const theta = (s / steps) * Math.PI * 2;
        const rr = r * Math.cos(glyph.n * theta);
        const x = Math.cos(theta) * rr;
        const y = Math.sin(theta) * rr;
        if (s === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      break;
    }
  }
  ctx.closePath();
}

/**
 * Lightweight autocorrelation pitch detector for the LIVE path only (the
 * deterministic path uses pitchy's McLeod output from the DNA). Cosmetic —
 * per determinism rule 7 this never feeds the final artwork.
 */
function detectPitch(amplitude: Float32Array, sampleRate: number): number | null {
  const n = amplitude.length;
  let energy = 0;
  for (let i = 0; i < n; i++) energy += amplitude[i] * amplitude[i];
  if (energy / n < 1e-5) return null;

  const minLag = Math.floor(sampleRate / 1000); // 1000 Hz ceiling
  const maxLag = Math.min(n - 1, Math.floor(sampleRate / 70)); // 70 Hz floor
  let bestLag = -1;
  let bestCorr = 0;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let corr = 0;
    for (let i = 0; i < n - lag; i++) corr += amplitude[i] * amplitude[i + lag];
    corr /= n - lag;
    if (corr > bestCorr) {
      bestCorr = corr;
      bestLag = lag;
    }
  }

  if (bestLag <= 0 || bestCorr < (energy / n) * 0.5) return null; // demand a clear periodic peak
  return sampleRate / bestLag;
}

export const noteMandalaRendererFactory: RendererFactory = {
  capabilities: CAPABILITIES,
  create: () => new NoteMandalaRenderer(),
};
