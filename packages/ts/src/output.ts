/**
 * Run output — everything the crawler produces on disk, written incrementally so a
 * run that is interrupted still leaves usable files.
 *
 *   <outDir>/<runId>/
 *     run.json           config, timing, loader/Sauce job info, graph stats, verdict
 *     nodes.jsonl        one line per graph node (pages visited, failed, or left on the frontier)
 *     edges.jsonl        one line per distinct in-scope link between two pages
 *     pages/<pageId>.jsonl   one line per hyperlink found on that page (all of them, incl. external)
 *     screenshots/<pageId>.png  full-page screenshot of the page as loaded (browser targets only)
 *     graph.json         the whole graph in one document (nodes + edges + stats)
 *     graph.dot          Graphviz rendering of the same graph
 */

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { GraphEdge, GraphNode, LinkGraph, ScreenshotInfo } from './graph.ts';
import type { ScreenshotMethod } from './extract.ts';

/** One line in pages/<pageId>.jsonl: a hyperlink as seen on `pageId`. */
export interface LinkRecord {
  /** Stable id: `<pageId>#<index>`. */
  linkId: string;
  /** Page the link was found on. */
  pageId: string;
  pageUrl: string;
  pageDepth: number;
  /** Position of the anchor on the page (document order, 0-based). */
  index: number;
  /** Absolute href exactly as the browser resolved it. */
  href: string;
  /** Normalized target URL (fragment dropped, host lowercased, …) or null if unparsable. */
  normalizedUrl: string | null;
  /** Page id of the target, when it is an http(s) URL. */
  targetPageId: string | null;
  text: string;
  rel?: string;
  target?: string;
  /** http/https link (anything a browser could navigate to). */
  crawlable: boolean;
  /** Allowed by the configured scope (same-origin / same-site / any). */
  inScope: boolean;
  /** Target had not been discovered before this link (first sighting). */
  newPage: boolean;
  /** Link points back at the page it is on. */
  selfLink: boolean;
  discoveredAt: string;
}

export interface RunOutputPaths {
  runDir: string;
  pagesDir: string;
  screenshotsDir: string;
  runJson: string;
  reportMd: string;
  verificationJson: string;
  nodesJsonl: string;
  edgesJsonl: string;
  graphJson: string;
  graphDot: string;
}

export interface OutputWriter {
  readonly paths: RunOutputPaths;
  pageFile(pageId: string): string;
  writePageLinks(pageId: string, records: LinkRecord[]): void;
  /** Store a PNG; returns the facts recorded on the node (path relative to the run folder, dimensions, method). */
  writeScreenshot(pageId: string, png: Buffer, method: ScreenshotMethod): ScreenshotInfo;
  /** Human-readable report rendered from the structured records (report.md). */
  writeReport(markdown: string): void;
  appendNode(node: GraphNode): void;
  appendEdge(edge: GraphEdge): void;
  writeGraph(graph: LinkGraph): void;
  writeRun(run: unknown): void;
}

export function runOutputPaths(outDir: string, runId: string): RunOutputPaths {
  const runDir = path.resolve(outDir, runId);
  return {
    runDir,
    pagesDir: path.join(runDir, 'pages'),
    screenshotsDir: path.join(runDir, 'screenshots'),
    runJson: path.join(runDir, 'run.json'),
    reportMd: path.join(runDir, 'report.md'),
    verificationJson: path.join(runDir, 'verification.json'),
    nodesJsonl: path.join(runDir, 'nodes.jsonl'),
    edgesJsonl: path.join(runDir, 'edges.jsonl'),
    graphJson: path.join(runDir, 'graph.json'),
    graphDot: path.join(runDir, 'graph.dot'),
  };
}

/** Filesystem writer. Creates the run folder on construction. */
export class FileOutputWriter implements OutputWriter {
  readonly paths: RunOutputPaths;

  constructor(outDir: string, runId: string) {
    this.paths = runOutputPaths(outDir, runId);
    mkdirSync(this.paths.pagesDir, { recursive: true });
    mkdirSync(this.paths.screenshotsDir, { recursive: true });
    writeFileSync(this.paths.nodesJsonl, '');
    writeFileSync(this.paths.edgesJsonl, '');
  }

  pageFile(pageId: string): string {
    return path.join(this.paths.pagesDir, `${pageId}.jsonl`);
  }

  writePageLinks(pageId: string, records: LinkRecord[]): void {
    writeFileSync(this.pageFile(pageId), toJsonl(records));
  }

  writeScreenshot(pageId: string, png: Buffer, method: ScreenshotMethod): ScreenshotInfo {
    writeFileSync(path.join(this.paths.screenshotsDir, `${pageId}.png`), png);
    return screenshotInfo(`screenshots/${pageId}.png`, png, method);
  }

  writeReport(markdown: string): void {
    writeFileSync(this.paths.reportMd, markdown);
  }

  appendNode(node: GraphNode): void {
    appendFileSync(this.paths.nodesJsonl, JSON.stringify(node) + '\n');
  }

  appendEdge(edge: GraphEdge): void {
    appendFileSync(this.paths.edgesJsonl, JSON.stringify(edge) + '\n');
  }

  writeGraph(graph: LinkGraph): void {
    writeFileSync(this.paths.graphJson, JSON.stringify(graph.toJSON(), null, 2) + '\n');
    writeFileSync(this.paths.graphDot, graph.toDot());
  }

  writeRun(run: unknown): void {
    writeFileSync(this.paths.runJson, JSON.stringify(run, null, 2) + '\n');
  }
}

/** In-memory writer for tests and library use. */
export class MemoryOutputWriter implements OutputWriter {
  readonly paths: RunOutputPaths;
  readonly pages = new Map<string, LinkRecord[]>();
  readonly screenshots = new Map<string, Buffer>();
  readonly nodes: GraphNode[] = [];
  readonly edges: GraphEdge[] = [];
  graph: LinkGraph | undefined;
  run: unknown;

  constructor(outDir = '/dev/null', runId = 'memory') {
    this.paths = runOutputPaths(outDir, runId);
  }

  pageFile(pageId: string): string {
    return path.join(this.paths.pagesDir, `${pageId}.jsonl`);
  }

  writePageLinks(pageId: string, records: LinkRecord[]): void {
    this.pages.set(pageId, records);
  }

  writeScreenshot(pageId: string, png: Buffer, method: ScreenshotMethod): ScreenshotInfo {
    this.screenshots.set(pageId, png);
    return screenshotInfo(`screenshots/${pageId}.png`, png, method);
  }

  report: string | undefined;
  writeReport(markdown: string): void {
    this.report = markdown;
  }

  appendNode(node: GraphNode): void {
    this.nodes.push({ ...node });
  }

  appendEdge(edge: GraphEdge): void {
    this.edges.push({ ...edge });
  }

  writeGraph(graph: LinkGraph): void {
    this.graph = graph;
  }

  writeRun(run: unknown): void {
    this.run = run;
  }
}

/** Read width/height from the PNG IHDR chunk (no decoder needed). */
export function pngDimensions(png: Buffer): { width: number; height: number } | null {
  if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47) return null;
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

export function screenshotInfo(relPath: string, png: Buffer, method: ScreenshotMethod, maxHeight = 10_000): ScreenshotInfo {
  const dims = pngDimensions(png) ?? { width: 0, height: 0 };
  return { path: relPath, width: dims.width, height: dims.height, bytes: png.length, method, truncated: dims.height >= maxHeight };
}

export function toJsonl(records: readonly unknown[]): string {
  return records.map((r) => JSON.stringify(r)).join('\n') + (records.length ? '\n' : '');
}

/** Parse JSONL text back into objects (used by tests and by consumers of the output). */
export function parseJsonl<T = unknown>(text: string): T[] {
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as T);
}
