import type { LiveFeed } from "../audio/liveFeed";
import type { SoundscapeRenderer } from "../renderers/contract";

export interface LiveLoopHandle {
  stop(): void;
}

/**
 * rAF loop driving a renderer's cosmetic liveFrame(). Purely a preview —
 * never contributes to the deterministic final artwork.
 */
export function startLiveLoop(renderer: SoundscapeRenderer, feed: LiveFeed): LiveLoopHandle {
  let frameIndex = 0;
  let rafId = 0;
  let stopped = false;

  function tick() {
    if (stopped) return;
    if (renderer.capabilities.supportsLive && renderer.liveFrame) {
      renderer.liveFrame(feed.sample(), frameIndex++);
    }
    rafId = requestAnimationFrame(tick);
  }

  rafId = requestAnimationFrame(tick);

  return {
    stop() {
      stopped = true;
      cancelAnimationFrame(rafId);
    },
  };
}
