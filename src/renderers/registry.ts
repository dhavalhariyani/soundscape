import type { RendererFactory } from "./contract";
import { chladniRendererFactory } from "./chladni";
import { circlePackingRendererFactory } from "./circlePacking";
import { flowFieldRendererFactory } from "./flowField";
import { lSystemTreeRendererFactory } from "./lSystemTree";
import { noiseFieldRendererFactory } from "./noiseField";
import { noteMandalaRendererFactory } from "./noteMandala";
import { nullRendererFactory } from "./nullRenderer";
import { particleCloudsRendererFactory } from "./particleClouds";
import { voronoiRendererFactory } from "./voronoi";

/**
 * Explicit flat registry — the only "plugin" surface. Adding a renderer is
 * one new file + one line here; no core changes.
 */
export const registry: Record<string, RendererFactory> = {
  null: nullRendererFactory,
  "flow-field": flowFieldRendererFactory,
  chladni: chladniRendererFactory,
  "particle-clouds": particleCloudsRendererFactory,
  voronoi: voronoiRendererFactory,
  "noise-field": noiseFieldRendererFactory,
  "note-mandala": noteMandalaRendererFactory,
  "lsystem-tree": lSystemTreeRendererFactory,
  "circle-packing": circlePackingRendererFactory,
};

export function registerRenderer(factory: RendererFactory): void {
  registry[factory.capabilities.id] = factory;
}

export function listRenderers(): RendererFactory[] {
  return Object.values(registry).filter((r) => r.capabilities.id !== "null");
}

export function getRenderer(id: string): RendererFactory {
  const factory = registry[id];
  if (!factory) throw new Error(`Unknown renderer: ${id}`);
  return factory;
}
