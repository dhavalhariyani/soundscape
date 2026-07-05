# Soundscape

Turns audio into deterministic generative artwork — zero AI, zero server, zero API cost. Same audio file + same renderer + same seed produces pixel-identical output, forever (for a given renderer version — see below).

## Running

```
npm install
npm run dev       # dev server
npm run build     # production build (static, deploys anywhere)
npm test          # unit + renderer-determinism tests
npm run lint      # includes the determinism guardrail (see below)
```

Add `?debug=1` to the dev server URL to see every registered renderer rendered against one fixed synthetic fixture, side by side — useful for a quick "does it still look right" check after a refactor.

## How it works

```
Audio (file or mic) -> decode (pinned 44.1kHz) -> analysis worker
  (Meyda + pitchy + web-audio-beat-detector) -> Visual DNA
  -> renderer registry -> deterministic final artwork -> PNG export
```

Live preview (an `AnalyserNode`-driven cosmetic loop) runs alongside this, purely for visual feedback — it never feeds the final artwork.

## The determinism contract

This is the entire reason the app exists, so it's enforced structurally, not just by convention:

1. **Seed derivation never depends on decode.** The seed is derived from a SHA-256 hash of the raw uploaded file bytes, before any decoding happens — so it's stable regardless of any cross-browser audio-decoder variance.
2. **Analysis never touches `AnalyserNode`.** All feature extraction (`src/dna/buildDNA.ts`) runs on decoded PCM via Meyda/pitchy/web-audio-beat-detector — pure math, byte-reproducible for the same input array.
3. **Visual DNA values are quantized** to a few significant digits at one choke point (`src/dna/quantize.ts`) before anything downstream reads them, absorbing residual decoder float noise.
4. **Renderers only receive randomness through their mount** (`mount.rng`, `mount.noise` — see `src/renderers/contract.ts`). `Math.random`, `Date.now`, and `performance.now` are banned by an ESLint rule scoped to `src/renderers/**` and `src/render/**` (`eslint.config.js`).
5. **Animation is frame-index driven**, never wall-clock. The final artwork is produced by calling `renderFrame({ frameIndex: 'final' })` once — a pure function of the renderer's `init()` state.
6. **Every renderer declares a `version` number** (`RendererCapabilities.version`). It's part of the seed formula, so bumping it on any algorithm change means an old export is reproducible for the renderer version that produced it — never silently reinterpreted after an update.
7. **Live preview is explicitly outside this contract.** It's cosmetic, `AnalyserNode`-driven, and clearly labeled in the UI as "not the final artwork." For mic input specifically, the true final artwork only becomes available once recording stops (record -> decode -> analyze), because accumulating live frames would violate rule 2.

## Adding a renderer

Implement `SoundscapeRenderer` (`src/renderers/contract.ts`) in a new file under `src/renderers/`, then add one line to the registry (`src/renderers/registry.ts`). No other file needs to change — that's the point. Draw exclusively in normalized `[0,1]x[0,1]` space via `renderers/shared/transform.ts`, so PNG export at 2x-4x is a pure coordinate transform rather than a bitmap upscale.

## Known caveats

- Cross-browser bit-identical PNGs are engineered to be highly likely (quantization absorbs most decoder float deltas) but aren't a hard cryptographic guarantee — only "same renderer version, same seed, same decoded PCM" is truly bit-exact.
- `web-audio-beat-detector` needs a real `AudioBuffer`, so beat/tempo detection runs on the main thread, not inside the analysis worker (which stays Web-Audio-API-free by design).
