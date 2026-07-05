/**
 * Hashes raw file bytes (not decoded PCM) via SHA-256. Seed derivation is
 * independent of decode this way — identical forever regardless of any
 * cross-browser decoder float variance (determinism rule 1).
 */
export async function hashFileBytes(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
