/**
 * Derives the resolved seed string for a renderer run. This is the single
 * choke point for seed derivation — renderers never construct their own.
 * Including rendererVersion means a past export is reproducible for the
 * renderer version that produced it, and never silently reinterpreted after
 * an algorithm change (see plan: Determinism contract, rule 6).
 */
export function deriveSeed(
  fileHash: string,
  rendererId: string,
  rendererVersion: number,
  userSeed: string,
): string {
  return `${fileHash}|${rendererId}|v${rendererVersion}|${userSeed}`;
}
