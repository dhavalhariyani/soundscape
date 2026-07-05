import type { VisualDNA } from "../dna/schema";
import type { RendererFactory } from "../renderers/contract";
import { MAX_CANVAS_DIMENSION } from "../render/canvasPool";
import { renderFinalArtwork } from "../render/finalRender";

export interface PngExportOptions {
  factory: RendererFactory;
  dna: VisualDNA;
  userSeed: string;
  baseSize: number;
  scale: 1 | 2 | 3 | 4;
}

/**
 * Re-renders the artwork from scratch at export resolution (never upscales
 * the preview bitmap) and returns a PNG blob. Renderers draw in normalized
 * [0,1]^2 space, so scaling is purely a matter of the canvas pixel size.
 */
export async function exportPNG(opts: PngExportOptions): Promise<Blob> {
  const { factory, dna, userSeed, baseSize, scale } = opts;
  const size = Math.min(baseSize * scale, MAX_CANVAS_DIMENSION);

  const { canvas } = renderFinalArtwork({ factory, dna, userSeed, width: size, height: size });

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("canvas.toBlob returned null"));
    }, "image/png");
  });
}
