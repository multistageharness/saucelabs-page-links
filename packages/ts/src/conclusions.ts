/**
 * Conclusions — the canonical, agent-readable statements a run makes, each tied by
 * stable ids to the records that support it. Everything a human report says about
 * the crawl must come from here, never from prose or layout.
 *
 * Evidence refs (see run.json#artifacts for the file each one lives in):
 *   node:<pageId>  edge:<from>-><to>  link:<pageId>#<index>  screenshot:<pageId>
 *   error:E-<pageId>  job:<jobId>  file:<relative path>
 */

import type { GraphEdge, GraphNode, GraphStats, LinkGraph } from './graph.ts';

export type ConclusionKind =
  | 'verdict'
  | 'root-loaded'
  | 'page-error'
  | 'leaf'
  | 'frontier'
  | 'screenshots'
  | 'sauce-job'
  | 'stats';

export interface Conclusion {
  /** Stable id, e.g. C-verdict, C-leaf-p_ab12cd34ef56. */
  id: string;
  kind: ConclusionKind;
  /** One-sentence statement, fully determined by `value` + `evidence`. */
  statement: string;
  /** Machine-readable value the statement is about. */
  value: unknown;
  /** Record references that support the statement. Never empty. */
  evidence: string[];
}

export interface ConclusionInput {
  rootPageId: string;
  startUrl: string;
  maxDepth: number;
  maxPages: number;
  passed: boolean;
  pagesLoaded: number;
  linksCaptured: number;
  screenshots: number;
  stats: GraphStats;
  errors: { errorId: string; pageId: string; url: string; error: string }[];
  job?: { jobId?: string; jobUrl?: string; jobStatus?: string; jobPassed?: boolean | null };
}

export const nodeRef = (pageId: string) => `node:${pageId}`;
export const edgeRef = (e: Pick<GraphEdge, 'from' | 'to'>) => `edge:${e.from}->${e.to}`;
export const screenshotRef = (pageId: string) => `screenshot:${pageId}`;
export const errorRef = (errorId: string) => `error:${errorId}`;
export const jobRef = (jobId: string) => `job:${jobId}`;
export const fileRef = (rel: string) => `file:${rel}`;

export function buildConclusions(input: ConclusionInput, graph: LinkGraph): Conclusion[] {
  const nodes = graph.nodes();
  const edges = graph.edges();
  const out: Conclusion[] = [];
  const root = graph.get(input.rootPageId);
  const visited = nodes.filter((n) => n.status === 'visited');
  const jobId = input.job?.jobId;

  out.push({
    id: 'C-verdict',
    kind: 'verdict',
    statement: input.passed
      ? 'The crawl passed: the start page loaded and no page failed.'
      : `The crawl failed: ${root?.status !== 'visited' ? 'the start page did not load' : `${input.errors.length} page(s) failed to load`}.`,
    value: { passed: input.passed, pagesFailed: input.errors.length, rootStatus: root?.status ?? 'missing' },
    evidence: [nodeRef(input.rootPageId), ...input.errors.map((e) => errorRef(e.errorId)), ...(jobId ? [jobRef(jobId)] : [])],
  });

  out.push({
    id: 'C-root-loaded',
    kind: 'root-loaded',
    statement: root?.status === 'visited' ? `The start page ${input.startUrl} loaded (title "${root.title ?? ''}").` : `The start page ${input.startUrl} did not load.`,
    value: { pageId: input.rootPageId, status: root?.status ?? 'missing', title: root?.title ?? null },
    evidence: [nodeRef(input.rootPageId)],
  });

  for (const e of input.errors) {
    out.push({
      id: `C-error-${e.pageId}`,
      kind: 'page-error',
      statement: `Page ${e.url} failed to load: ${e.error}`,
      value: { pageId: e.pageId, url: e.url, error: e.error },
      evidence: [errorRef(e.errorId), nodeRef(e.pageId)],
    });
  }

  for (const n of nodes.filter((x) => x.leaf && x.status === 'visited')) {
    const outEdges = edges.filter((e) => e.from === n.pageId);
    out.push({
      id: `C-leaf-${n.pageId}`,
      kind: 'leaf',
      statement: `${n.url} is an edge page (${leafReasonText(n)}).`,
      value: { pageId: n.pageId, depth: n.depth, leafReason: n.leafReason ?? null, outDegree: n.outDegree },
      evidence: [nodeRef(n.pageId), ...outEdges.map(edgeRef)],
    });
  }

  for (const reason of ['max-depth', 'max-pages'] as const) {
    const frontier = nodes.filter((n) => n.status === 'frontier' && n.skippedReason === reason);
    if (!frontier.length) continue;
    out.push({
      id: `C-frontier-${reason}`,
      kind: 'frontier',
      statement:
        reason === 'max-depth'
          ? `${frontier.length} page(s) were discovered beyond depth ${input.maxDepth} and not loaded.`
          : `${frontier.length} page(s) were left unloaded because the ${input.maxPages}-page cap was reached.`,
      value: { reason, count: frontier.length, pageIds: frontier.map((n) => n.pageId) },
      evidence: frontier.map((n) => nodeRef(n.pageId)),
    });
  }

  const shot = visited.filter((n) => n.screenshot);
  if (visited.length) {
    const truncated = shot.filter((n) => n.screenshot!.truncated).map((n) => n.pageId);
    out.push({
      id: 'C-screenshots',
      kind: 'screenshots',
      statement:
        shot.length === 0
          ? 'No screenshots were captured (no-browser target or screenshots disabled).'
          : `${shot.length} of ${visited.length} visited page(s) have a full-page screenshot${truncated.length ? `; ${truncated.length} hit the height cap` : ''}.`,
      value: {
        captured: shot.length,
        visited: visited.length,
        methods: countBy(shot.map((n) => n.screenshot!.method)),
        truncatedPageIds: truncated,
      },
      evidence: shot.length ? shot.map((n) => screenshotRef(n.pageId)) : visited.map((n) => nodeRef(n.pageId)),
    });
  }

  if (jobId) {
    const j = input.job!;
    out.push({
      id: 'C-sauce-job',
      kind: 'sauce-job',
      statement:
        j.jobPassed === true
          ? `Sauce Labs job ${jobId} recorded passed=true (status ${j.jobStatus ?? 'unknown'}).`
          : j.jobPassed === false
            ? `Sauce Labs job ${jobId} recorded passed=false (status ${j.jobStatus ?? 'unknown'}).`
            : `Sauce Labs job ${jobId} verdict could not be read back.`,
      value: { jobId, jobUrl: j.jobUrl ?? null, jobStatus: j.jobStatus ?? null, jobPassed: j.jobPassed ?? null },
      evidence: [jobRef(jobId)],
    });
  }

  out.push({
    id: 'C-stats',
    kind: 'stats',
    statement: `${input.stats.visited} page(s) visited, ${input.linksCaptured} link(s) captured, ${input.stats.edges} in-scope edge(s), ${input.stats.frontier} frontier node(s), ${input.stats.leaves} leaf page(s), deepest level ${input.stats.maxDepthReached}.`,
    value: { ...input.stats, linksCaptured: input.linksCaptured, pagesLoaded: input.pagesLoaded },
    evidence: [fileRef('nodes.jsonl'), fileRef('edges.jsonl'), ...visited.map((n) => fileRef(`pages/${n.pageId}.jsonl`))],
  });

  return out;
}

export function leafReasonText(n: GraphNode): string {
  switch (n.leafReason) {
    case 'max-depth':
      return `depth limit reached at depth ${n.depth}`;
    case 'no-links':
      return 'no in-scope links';
    case 'no-new-links':
      return 'every in-scope link points to an already-known page';
    case 'max-pages':
      return 'page cap reached';
    default:
      return 'leaf';
  }
}

function countBy(values: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const v of values) out[v] = (out[v] ?? 0) + 1;
  return out;
}
