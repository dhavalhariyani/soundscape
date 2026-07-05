import { createLiveFeed, type LiveFeed } from "../audio/liveFeed";
import { startMicSession, type MicSession } from "../audio/mic";
import { analyzeFileBytes } from "../dna/analyzeFile";
import { createEmptyDNA } from "../dna/emptyDNA";
import { exportPNG } from "../export/pngExport";
import { createNoiseFieldFactory } from "../determinism/noise";
import { SeededRng } from "../determinism/prng";
import { deriveSeed } from "../determinism/seed";
import { renderFinalArtwork } from "../render/finalRender";
import { startLiveLoop, type LiveLoopHandle } from "../render/liveLoop";
import { getRenderer, listRenderers } from "../renderers/registry";
import type { SoundscapeRenderer } from "../renderers/contract";
import type { VisualDNA } from "../dna/schema";
import { getState, setState } from "../state";
import { downloadBlob } from "../utils/download";
import { qs } from "./dom";

const PREVIEW_SIZE = 640;
const THUMB_SIZE = 72;

const CHROMA_NAMES = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];

/** Poetic-but-plain status lines — the app's speaking voice. */
const VOICE = {
  idle: "Drop a sound. Leave with a picture.",
  listening: "Listening…",
  developing: (pct: number) => `Developing the image… ${pct}%`,
  recording: "Recording. What you see now is a live sketch — the true artwork develops when you stop.",
  finishing: "Fixing the recording…",
  exported: "Print saved. The same sound and seed will always make this exact picture.",
  exporting: "Making the print…",
};

export function mountControls(root: HTMLElement): void {
  root.innerHTML = `
    <header class="masthead">
      <div class="wordmark">SOUND<span class="dot">·</span>SCAPE</div>
      <p class="tagline">Every sound carries a picture. Same sound, same seed — the same picture, forever.</p>
    </header>
    <main class="layout">
      <aside class="panel">
        <section>
          <h2 class="panel-label">Source</h2>
          <label class="drop-zone" id="drop-zone">
            <input type="file" id="file-input" accept="audio/*" hidden />
            <span class="drop-title">Drop a sound</span>
            <span class="drop-sub">or click to choose a file</span>
          </label>
          <button id="record-btn" class="mic-btn"><span class="rec-dot">●</span>Record microphone</button>
        </section>
        <section>
          <h2 class="panel-label">Renderer</h2>
          <div class="chips" id="renderer-chips"></div>
        </section>
        <section>
          <h2 class="panel-label">Seed</h2>
          <div class="seed-row">
            <input type="text" id="seed-input" value="default" spellcheck="false" />
            <button id="seed-dice" class="icon-btn" title="New random seed">⟳</button>
          </div>
        </section>
        <section>
          <h2 class="panel-label">Print</h2>
          <div class="export-row">
            <select id="export-scale">
              <option value="1">1×</option>
              <option value="2" selected>2×</option>
              <option value="3">3×</option>
              <option value="4">4×</option>
            </select>
            <button id="export-btn" class="primary-btn" disabled>Export PNG</button>
          </div>
        </section>
        <p id="status" class="status">${VOICE.idle}</p>
      </aside>

      <section class="stage">
        <div class="stage-bar">
          <button id="tab-final" class="tab active">Final artwork</button>
          <button id="tab-live" class="tab">Live performance</button>
          <span class="spacer"></span>
          <button id="play-btn" disabled>▶ Perform</button>
        </div>

        <div id="stage-empty" class="stage-empty">
          <span class="empty-line">The gallery is empty.</span>
          <span class="empty-rule"></span>
          <span class="empty-line">Bring it a sound.</span>
        </div>

        <figure id="final-frame" class="frame">
          <div class="mat"><canvas id="final-canvas" width="${PREVIEW_SIZE}" height="${PREVIEW_SIZE}"></canvas></div>
          <figcaption class="plaque" id="plaque">
            <div class="plaque-title">Untitled</div>
          </figcaption>
        </figure>

        <figure id="live-frame" class="frame">
          <div class="mat"><canvas id="live-canvas" width="${PREVIEW_SIZE}" height="${PREVIEW_SIZE}"></canvas></div>
          <figcaption class="plaque">
            <div class="plaque-note">A live sketch, drawn as the sound plays. It is not the final artwork — that one is deterministic, and waiting on the other tab.</div>
          </figcaption>
        </figure>
      </section>
    </main>
  `;

  const dropZone = qs<HTMLLabelElement>("#drop-zone", root);
  const fileInput = qs<HTMLInputElement>("#file-input", root);
  const chipsHost = qs<HTMLDivElement>("#renderer-chips", root);
  const seedInput = qs<HTMLInputElement>("#seed-input", root);
  const seedDice = qs<HTMLButtonElement>("#seed-dice", root);
  const playBtn = qs<HTMLButtonElement>("#play-btn", root);
  const recordBtn = qs<HTMLButtonElement>("#record-btn", root);
  const exportBtn = qs<HTMLButtonElement>("#export-btn", root);
  const exportScale = qs<HTMLSelectElement>("#export-scale", root);
  const status = qs<HTMLParagraphElement>("#status", root);
  const stageEmpty = qs<HTMLDivElement>("#stage-empty", root);
  const finalFrame = qs<HTMLElement>("#final-frame", root);
  const liveFrame = qs<HTMLElement>("#live-frame", root);
  const tabFinal = qs<HTMLButtonElement>("#tab-final", root);
  const tabLive = qs<HTMLButtonElement>("#tab-live", root);
  const plaque = qs<HTMLElement>("#plaque", root);
  const liveCanvas = qs<HTMLCanvasElement>("#live-canvas", root);
  const finalCanvas = qs<HTMLCanvasElement>("#final-canvas", root);

  let audioBuffer: AudioBuffer | null = null;
  let audioContext: AudioContext | null = null;
  let liveLoopHandle: LiveLoopHandle | null = null;
  let liveRenderer: SoundscapeRenderer | null = null;
  let liveFeed: LiveFeed | null = null;
  let sourceNode: AudioBufferSourceNode | null = null;
  let micSession: MicSession | null = null;
  let sourceName = "Untitled";
  let thumbnailRun = 0; // increments per analysis; stale async thumbnail loops check it and bail

  setState({ userSeed: seedInput.value || "default" });

  // ---------------------------------------------------------- renderer chips

  const chipCanvases = new Map<string, HTMLCanvasElement>();

  for (const factory of listRenderers()) {
    const { id, displayName } = factory.capabilities;
    const chip = document.createElement("button");
    chip.className = "chip";
    chip.dataset.rendererId = id;
    chip.title = displayName;

    const thumb = document.createElement("canvas");
    thumb.width = THUMB_SIZE;
    thumb.height = THUMB_SIZE;
    chipCanvases.set(id, thumb);

    const name = document.createElement("span");
    name.className = "chip-name";
    name.textContent = displayName;

    chip.appendChild(thumb);
    chip.appendChild(name);
    chip.addEventListener("click", () => {
      setActiveChip(id);
      setState({ rendererId: id });
      renderFinal();
      updatePlaque();
    });
    chipsHost.appendChild(chip);
  }

  function setActiveChip(id: string): void {
    chipsHost.querySelectorAll(".chip").forEach((c) => {
      c.classList.toggle("active", (c as HTMLElement).dataset.rendererId === id);
    });
  }

  const firstRenderer = listRenderers()[0].capabilities.id;
  setActiveChip(firstRenderer);
  setState({ rendererId: firstRenderer });

  /** Renders each renderer's thumbnail from the real DNA, one per frame so the UI never janks. */
  async function paintThumbnails(dna: VisualDNA): Promise<void> {
    const run = ++thumbnailRun;
    for (const factory of listRenderers()) {
      if (run !== thumbnailRun) return; // superseded by a newer analysis
      const target = chipCanvases.get(factory.capabilities.id);
      if (!target) continue;
      const { canvas } = renderFinalArtwork({
        factory,
        dna,
        userSeed: getState().userSeed,
        width: THUMB_SIZE,
        height: THUMB_SIZE,
      });
      const ctx = target.getContext("2d")!;
      ctx.clearRect(0, 0, THUMB_SIZE, THUMB_SIZE);
      ctx.drawImage(canvas, 0, 0);
      await new Promise((r) => requestAnimationFrame(r));
    }
  }

  // ------------------------------------------------------------------- tabs

  function showTab(which: "final" | "live"): void {
    tabFinal.classList.toggle("active", which === "final");
    tabLive.classList.toggle("active", which === "live");
    if (getState().dna) {
      finalFrame.classList.toggle("active", which === "final");
      liveFrame.classList.toggle("active", which === "live");
    }
  }

  tabFinal.addEventListener("click", () => showTab("final"));
  tabLive.addEventListener("click", () => showTab("live"));

  function revealStage(): void {
    stageEmpty.style.display = "none";
    showTab("final");
  }

  // ------------------------------------------------------------------ seed

  seedInput.addEventListener("change", () => {
    setState({ userSeed: seedInput.value || "default" });
    renderFinal();
    updatePlaque();
    const dna = getState().dna;
    if (dna) void paintThumbnails(dna);
  });

  seedDice.addEventListener("click", () => {
    // UI-level seed *choice* may be random — determinism starts once a seed
    // is chosen (the lint rule guards renderers, not the picker).
    seedInput.value = Math.random().toString(36).slice(2, 8);
    seedInput.dispatchEvent(new Event("change"));
  });

  // ----------------------------------------------------------------- source

  ["dragenter", "dragover"].forEach((evt) =>
    dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropZone.classList.add("dragging");
    }),
  );
  ["dragleave", "drop"].forEach((evt) =>
    dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropZone.classList.remove("dragging");
    }),
  );
  dropZone.addEventListener("drop", (e) => {
    const file = (e as DragEvent).dataTransfer?.files?.[0];
    if (file) void handleFile(file);
  });

  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (file) void handleFile(file);
  });

  async function handleFile(file: File): Promise<void> {
    stopLive();
    sourceName = file.name.replace(/\.[^.]+$/, "");
    setWorking(VOICE.listening);
    playBtn.disabled = true;
    exportBtn.disabled = true;

    const bytes = await file.arrayBuffer();
    const result = await analyzeFileBytes(bytes, (fraction) => {
      setWorking(VOICE.developing(Math.round(fraction * 100)));
    });
    onAnalyzed(result.dna, result.audioBuffer);
  }

  function onAnalyzed(dna: VisualDNA, buffer: AudioBuffer): void {
    audioBuffer = buffer;
    setState({ dna, fileHash: dna.provenance.fileHash });
    setIdle(describeTrack(dna));
    playBtn.disabled = false;
    exportBtn.disabled = false;
    revealStage();
    renderFinal();
    updatePlaque();
    void paintThumbnails(dna);
  }

  function describeTrack(dna: VisualDNA): string {
    const dur = dna.provenance.durationSeconds.toFixed(1);
    const bpm = dna.summary.bpm ? `${Math.round(dna.summary.bpm)} bpm` : "no steady pulse";
    const key = CHROMA_NAMES[dna.summary.dominantChroma] ?? "—";
    return `Heard ${dur}s of sound — ${bpm}, leaning toward ${key}. The picture is on the wall.`;
  }

  // ------------------------------------------------------------------ voice

  function setWorking(text: string): void {
    status.textContent = text;
    status.classList.add("working");
  }
  function setIdle(text: string): void {
    status.textContent = text;
    status.classList.remove("working");
  }

  // ----------------------------------------------------------------- plaque

  function updatePlaque(): void {
    const state = getState();
    if (!state.dna) return;
    const factory = getRenderer(state.rendererId);
    const cap = factory.capabilities;
    const dna = state.dna;
    const bpm = dna.summary.bpm ? `${Math.round(dna.summary.bpm)} BPM` : "TEMPO FREE";
    const key = CHROMA_NAMES[dna.summary.dominantChroma] ?? "—";
    plaque.innerHTML = `
      <div class="plaque-title">“${escapeHtml(sourceName)}” — <em>${cap.displayName}</em></div>
      <div class="plaque-meta">
        ${dna.provenance.durationSeconds.toFixed(1)}S · ${bpm} · KEY-COLOR ${key}<br />
        SEED “${escapeHtml(state.userSeed)}” · RENDERER V${cap.version} · ${cap.determinism === "bit-exact" ? "REPRODUCIBLE, PIXEL FOR PIXEL" : "VISUALLY SEEDED"}
      </div>
      <div class="plaque-hash">${dna.provenance.fileHash}</div>
    `;
  }

  function escapeHtml(s: string): string {
    return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  }

  // ------------------------------------------------------------ final render

  function renderFinal(): void {
    const state = getState();
    if (!state.dna) return;
    const { canvas } = renderFinalArtwork({
      factory: getRenderer(state.rendererId),
      dna: state.dna,
      userSeed: state.userSeed,
      width: finalCanvas.width,
      height: finalCanvas.height,
    });
    const ctx = finalCanvas.getContext("2d")!;
    ctx.clearRect(0, 0, finalCanvas.width, finalCanvas.height);
    ctx.drawImage(canvas, 0, 0);
    // retrigger the hang animation so a re-render reads as a new piece going up
    finalFrame.classList.remove("active");
    if (tabFinal.classList.contains("active")) {
      void finalFrame.offsetWidth;
      finalFrame.classList.add("active");
    }
  }

  // ----------------------------------------------------------------- export

  exportBtn.addEventListener("click", async () => {
    const state = getState();
    if (!state.dna) return;
    exportBtn.disabled = true;
    setWorking(VOICE.exporting);
    try {
      const blob = await exportPNG({
        factory: getRenderer(state.rendererId),
        dna: state.dna,
        userSeed: state.userSeed,
        baseSize: PREVIEW_SIZE,
        scale: Number(exportScale.value) as 1 | 2 | 3 | 4,
      });
      downloadBlob(blob, `soundscape-${state.rendererId}-${state.userSeed}-${exportScale.value}x.png`);
      setIdle(VOICE.exported);
    } finally {
      exportBtn.disabled = false;
    }
  });

  // ------------------------------------------------------------ live (file)

  playBtn.addEventListener("click", () => {
    if (liveLoopHandle) {
      stopLive();
    } else {
      startLive();
    }
  });

  function startLive(): void {
    const state = getState();
    if (!audioBuffer || !state.dna) return;

    audioContext = new AudioContext();
    sourceNode = audioContext.createBufferSource();
    sourceNode.buffer = audioBuffer;
    sourceNode.connect(audioContext.destination);

    liveFeed = createLiveFeed(audioContext, sourceNode);
    liveRenderer = mountLiveRenderer(state.dna);
    liveLoopHandle = startLiveLoop(liveRenderer, liveFeed);

    sourceNode.start();
    sourceNode.onended = () => stopLive();
    playBtn.textContent = "■ Stop";
    showTab("live");
  }

  function stopLive(): void {
    liveLoopHandle?.stop();
    liveLoopHandle = null;
    liveRenderer?.dispose();
    liveRenderer = null;
    sourceNode?.stop();
    sourceNode = null;
    audioContext?.close();
    audioContext = null;
    liveFeed = null;
    playBtn.textContent = "▶ Perform";
  }

  function mountLiveRenderer(dna: VisualDNA): SoundscapeRenderer {
    const state = getState();
    const factory = getRenderer(state.rendererId);
    const rng = new SeededRng(
      deriveSeed(dna.provenance.fileHash, factory.capabilities.id, factory.capabilities.version, state.userSeed),
    );
    const ctx = liveCanvas.getContext("2d")!;
    const renderer = factory.create();
    renderer.init({
      ctx,
      width: liveCanvas.width,
      height: liveCanvas.height,
      rng,
      noise: createNoiseFieldFactory(rng),
      dna,
    });
    return renderer;
  }

  // ------------------------------------------------------------- live (mic)

  let micStarting = false;

  recordBtn.addEventListener("click", () => {
    if (micStarting) return; // ignore clicks while the permission prompt is up
    if (micSession) {
      void stopRecording();
    } else {
      void startRecording();
    }
  });

  /** Puts the source controls back into their idle state after a mic failure or finish. */
  function resetMicUI(): void {
    fileInput.disabled = false;
    recordBtn.disabled = false;
    recordBtn.textContent = "Record microphone";
    recordBtn.classList.remove("recording");
    if (!recordBtn.querySelector(".rec-dot")) {
      recordBtn.insertAdjacentHTML("afterbegin", '<span class="rec-dot">●</span>');
    }
    playBtn.disabled = !audioBuffer;
  }

  async function startRecording(): Promise<void> {
    stopLive();
    micStarting = true;
    playBtn.disabled = true;
    fileInput.disabled = true;
    setWorking(VOICE.recording);

    try {
      micSession = await startMicSession();
    } catch (err) {
      micSession = null;
      resetMicUI();
      const name = (err as DOMException)?.name;
      if (name === "NotAllowedError" || name === "SecurityError") {
        setIdle("The microphone was declined. Allow access in the browser and try again.");
      } else if (name === "NotFoundError" || name === "NotReadableError") {
        setIdle("No usable microphone was found. Check your input device and try again.");
      } else {
        setIdle("The microphone couldn't be started. Check the browser's permission settings.");
      }
      return;
    } finally {
      micStarting = false;
    }

    liveRenderer = mountLiveRendererForMic();
    liveLoopHandle = startLiveLoop(liveRenderer, micSession.liveFeed);
    recordBtn.textContent = "■ Stop & develop";
    recordBtn.classList.add("recording");
    stageEmpty.style.display = "none";
    liveFrame.classList.add("active");
    showTab("live");
  }

  function mountLiveRendererForMic(): SoundscapeRenderer {
    const state = getState();
    const factory = getRenderer(state.rendererId);
    const rng = new SeededRng(deriveSeed("live", factory.capabilities.id, factory.capabilities.version, state.userSeed));
    const ctx = liveCanvas.getContext("2d")!;
    const renderer = factory.create();
    renderer.init({
      ctx,
      width: liveCanvas.width,
      height: liveCanvas.height,
      rng,
      noise: createNoiseFieldFactory(rng),
      dna: createEmptyDNA(),
    });
    return renderer;
  }

  async function stopRecording(): Promise<void> {
    if (!micSession) return;
    recordBtn.disabled = true;
    setWorking(VOICE.finishing);

    const session = micSession;
    micSession = null;
    liveLoopHandle?.stop();
    liveLoopHandle = null;
    liveRenderer?.dispose();
    liveRenderer = null;

    try {
      const bytes = await session.stop();
      // A click-and-immediately-stop recording produces a header-only blob
      // that no decoder accepts — catch it with a clear message instead.
      if (bytes.byteLength < 2000) {
        resetMicUI();
        setIdle("That recording was too short to develop. Hold the note a little longer.");
        return;
      }
      sourceName = `Recording ${new Date().toLocaleTimeString()}`;
      const result = await analyzeFileBytes(bytes, (fraction) => {
        setWorking(VOICE.developing(Math.round(fraction * 100)));
      });
      resetMicUI();
      onAnalyzed(result.dna, result.audioBuffer);
    } catch {
      resetMicUI();
      setIdle("That recording couldn't be developed. Try recording again.");
    }
  }
}
