import type { VisualDNA } from "./dna/schema";

export interface AppState {
  fileHash: string | null;
  dna: VisualDNA | null;
  rendererId: string;
  userSeed: string;
}

type Listener = (state: AppState) => void;

const state: AppState = {
  fileHash: null,
  dna: null,
  rendererId: "null",
  userSeed: "default",
};

const listeners = new Set<Listener>();

export function getState(): AppState {
  return state;
}

export function setState(patch: Partial<AppState>): void {
  Object.assign(state, patch);
  listeners.forEach((l) => l(state));
}

export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
