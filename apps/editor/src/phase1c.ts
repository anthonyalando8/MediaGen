/**
 * Verification-only browser entry for SEABYTES_MOTION_PHASE1C_VERIFICATION.md.
 * It deliberately calls the production scene compiler, evaluator, WebGL
 * renderer, texture loaders, and MP4 export path. Nothing here is imported by
 * the normal editor entry point or shipped into its bundle.
 */
import { evaluateComposition, toFrame, type AssetRef, type Project } from "core";
import type { RenderNode, RenderTree } from "contract";
import { exportToMp4, defaultExportDeps, type ExportMediaService } from "export";
import type { MediaAssetRef } from "media";
import { createWebGLRenderer, type MediaService, type Renderer } from "renderer-webgl";
import { createRegistry } from "./bootstrap/register-kinds";
import { compileSceneToProject, type SceneDoc } from "./persistence/scene-import";

type BrowserConsoleEntry = { level: string; text: string };
type Phase1cApi = {
  ready: boolean;
  fixture?: string;
  project?: Project;
  frame?: number;
  progress?: { completed: number; total: number };
  exportMs?: number;
  exportBytes?: number;
  console: BrowserConsoleEntry[];
  loadScene(name: string, scene: SceneDoc): Promise<Record<string, unknown>>;
  renderAt(frame: number): Promise<Record<string, unknown>>;
  inspectAt(frame: number): Record<string, unknown>;
  exportMp4(fileName: string, width?: number, height?: number): Promise<Record<string, unknown>>;
};

declare global { interface Window { phase1c: Phase1cApi } }

const stage = document.querySelector<HTMLDivElement>("#stage")!;
const status = document.querySelector<HTMLDivElement>("#status")!;
const registry = createRegistry();
let renderer: Renderer | undefined;
let canvas: HTMLCanvasElement | undefined;

function asset(project: Project, id: string): AssetRef | undefined {
  return project.assets.find((candidate) => candidate.id === id);
}

function mediaService(project: Project): ExportMediaService {
  return {
    resolveAsset(assetId) {
      const found = asset(project, assetId);
      if (!found) return undefined;
      return {
        id: found.id,
        kind: found.kind as MediaAssetRef["kind"],
        url: found.proxy ?? found.master,
      };
    },
  } satisfies MediaService;
}

function comp() {
  const project = window.phase1c.project;
  if (!project) throw new Error("No fixture loaded");
  return project.comps[project.rootCompId];
}

function treeAt(frame: number): RenderTree {
  const project = window.phase1c.project!;
  return evaluateComposition(
    comp(),
    toFrame(frame),
    registry,
    (id) => {
      const found = asset(project, id);
      return found?.width && found?.height ? { width: found.width, height: found.height } : undefined;
    },
  );
}

function flatten(nodes: RenderNode[]): RenderNode[] {
  const out: RenderNode[] = [];
  const visit = (node: RenderNode) => {
    out.push(node);
    if ("children" in node && Array.isArray(node.children)) node.children.forEach(visit);
    if (node.t === "transitionGroup") {
      visit(node.from);
      visit(node.to);
    }
  };
  nodes.forEach(visit);
  return out;
}

const api: Phase1cApi = {
  ready: true,
  console: [],
  async loadScene(name, scene) {
    renderer?.destroy();
    stage.replaceChildren();
    // Text layout measures glyphs at compile time; measuring before the Inter
    // webfont has loaded uses the narrower fallback and words then overlap.
    await Promise.all(["400", "500", "600", "700"].map((w) => document.fonts.load(`${w} 40px Inter`)));
    const project = compileSceneToProject(scene);
    const root = project.comps[project.rootCompId];
    canvas = document.createElement("canvas");
    canvas.width = 540;
    canvas.height = 960;
    stage.append(canvas);
    renderer = createWebGLRenderer(canvas, mediaService(project));
    renderer.setFps(root.fps);
    renderer.setCompSize(root.size.width, root.size.height);
    renderer.setViewport(canvas.width / root.size.width, 0, 0);
    this.fixture = name;
    this.project = project;
    this.frame = 0;
    status.textContent = `${name}: loaded`;
    await this.renderAt(0);
    return { name, fps: root.fps, durationFrames: root.duration, width: root.size.width, height: root.size.height, assets: project.assets.length, audioTracks: root.audioTracks?.length ?? 0 };
  },
  async renderAt(frame) {
    if (!renderer) throw new Error("No renderer");
    const root = comp();
    const safeFrame = Math.max(0, Math.min(Number(root.duration) - 1, Math.round(frame)));
    const tree = treeAt(safeFrame);
    await renderer.prepareFrame(tree, root.fps);
    renderer.render(tree, false, toFrame(safeFrame), safeFrame / root.fps);
    // Let asynchronous image uploads settle, then draw the exact frame again.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await renderer.prepareFrame(tree, root.fps);
    renderer.render(tree, false, toFrame(safeFrame), safeFrame / root.fps);
    this.frame = safeFrame;
    status.textContent = `${this.fixture}: frame ${safeFrame}`;
    return this.inspectAt(safeFrame);
  },
  inspectAt(frame) {
    const tree = treeAt(frame);
    const nodes = flatten(tree.nodes);
    const summarized = nodes.map((node) => ({
      id: String(node.id), t: node.t, opacity: node.opacity,
      matrix: node.matrix, box: "box" in node ? node.box : undefined,
      ref: "ref" in node ? node.ref : undefined,
      text: node.t === "text" ? node.runs.map((run) => run.text).join("") : undefined,
      progress: node.t === "transitionGroup" ? node.progress : undefined,
      passes: "passes" in node ? node.passes : undefined,
    }));
    return {
      frame,
      total: nodes.length,
      text: summarized.filter((node) => node.t === "text"),
      media: summarized.filter((node) => node.t === "image" || node.t === "video"),
      transition: summarized.filter((node) => node.t === "transitionGroup"),
      effects: summarized.filter((node) => Array.isArray(node.passes) && node.passes.length > 0),
      all: summarized,
    };
  },
  async exportMp4(fileName, width = 270, height = 480) {
    const project = this.project;
    if (!project) throw new Error("No fixture loaded");
    const root = comp();
    this.progress = { completed: 0, total: Number(root.duration) };
    const started = performance.now();
    status.textContent = `${this.fixture}: exporting`;
    const blob = await exportToMp4({
      comp: root,
      registry,
      outputSize: { width, height },
      videoBitrate: 750_000,
      resolveAsset: (id) => {
        const found = asset(project, id);
        return found?.width && found?.height ? { width: found.width, height: found.height } : undefined;
      },
      resolveAudioUrl: (id) => asset(project, id)?.master,
      onProgress: (completed, total) => {
        this.progress = { completed, total };
        status.textContent = `${this.fixture}: ${completed}/${total}`;
      },
    }, defaultExportDeps(mediaService(project)));
    this.exportMs = performance.now() - started;
    this.exportBytes = blob.size;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    status.textContent = `${this.fixture}: export complete`;
    return { fileName, bytes: blob.size, exportMs: this.exportMs, width, height, fps: root.fps, frames: root.duration };
  },
};

window.phase1c = api;
status.textContent = "ready";

for (const level of ["warn", "error"] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    api.console.push({ level, text: args.map((arg) => arg instanceof Error ? arg.stack ?? arg.message : String(arg)).join(" ") });
    original(...args);
  };
}
