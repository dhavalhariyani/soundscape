import type { RendererFactory, RendererMount, SoundscapeRenderer } from "./contract";

/**
 * Test-only renderer: clears the canvas to a seeded solid color. Proves the
 * full pipeline (registry -> init -> renderFrame -> export) holds without any
 * visual complexity. Stays in the registry permanently as a contract-
 * stability smoke test — see M5 verification.
 */
class NullRenderer implements SoundscapeRenderer {
  readonly capabilities = {
    id: "null",
    version: 1,
    displayName: "Null (test only)",
    contextKind: "2d" as const,
    determinism: "bit-exact" as const,
    supportsLive: false,
  };

  private mount: RendererMount | null = null;

  init(mount: RendererMount): void {
    this.mount = mount;
  }

  renderFrame(): void {
    if (!this.mount) throw new Error("NullRenderer.renderFrame called before init");
    const { ctx, width, height, rng } = this.mount;
    const hue = rng.range(0, 360);
    ctx.fillStyle = `hsl(${hue}, 60%, 50%)`;
    ctx.fillRect(0, 0, width, height);
  }

  dispose(): void {
    this.mount = null;
  }
}

export const nullRendererFactory: RendererFactory = {
  capabilities: {
    id: "null",
    version: 1,
    displayName: "Null (test only)",
    contextKind: "2d",
    determinism: "bit-exact",
    supportsLive: false,
  },
  create: () => new NullRenderer(),
};
