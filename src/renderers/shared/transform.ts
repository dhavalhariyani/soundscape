/**
 * Maps normalized [0,1]x[0,1] renderer-space coordinates to canvas pixel
 * space. Renderers must draw exclusively in normalized space and go through
 * this helper for pixel coordinates — that's what makes re-rendering at
 * export scale (2x-4x) a pure transform rather than a bitmap upscale.
 */
export interface Transform {
  x(nx: number): number;
  y(ny: number): number;
  /** Scales a normalized-space length (e.g. line width, radius) to pixels. */
  len(n: number): number;
}

export function createTransform(width: number, height: number): Transform {
  const minDim = Math.min(width, height);
  return {
    x(nx: number) {
      return nx * width;
    },
    y(ny: number) {
      return ny * height;
    },
    len(n: number) {
      return n * minDim;
    },
  };
}
