/**
 * Page graph — nodes are pages (by pageId), edges are hyperlinks between pages.
 *
 * Only in-scope, crawlable links become edges. External links are still written
 * to the page's JSONL, they just do not become graph nodes (that would explode the
 * graph for any real site). Nodes the crawler saw but did not load (beyond the
 * depth limit or the page cap) stay in the graph with status `frontier`, so the
 * boundary of the crawl is visible.
 */

export type NodeStatus = 'visited' | 'error' | 'frontier';

export interface GraphNode {
  pageId: string;
  url: string;
  depth: number;
  status: NodeStatus;
  title?: string;
  /** URL after redirects, when it differs from `url`. */
  finalUrl?: string;
  /** All anchors found on the page (including external and duplicates). */
  linkCount?: number;
  /** Distinct in-scope pages this page links to. */
  outDegree: number;
  inDegree: number;
  /**
   * A leaf is where the crawl stopped expanding from this page: it was visited and
   * linked to no page that had not already been discovered — because it is at the
   * depth limit, because it only links to known pages, or because it has no in-scope links.
   */
  leaf: boolean;
  leafReason?: 'max-depth' | 'no-new-links' | 'no-links' | 'max-pages';
  /** Why a frontier node was not loaded. */
  skippedReason?: 'max-depth' | 'max-pages';
  error?: string;
  /** Page id of the page that first discovered this one (undefined for the root). */
  discoveredBy?: string;
  loadMs?: number;
  /** Full-page screenshot facts (browser targets only). */
  screenshot?: ScreenshotInfo;
}

/** Everything an agent needs to know about a screenshot without opening the PNG. */
export interface ScreenshotInfo {
  /** Path relative to the run folder. */
  path: string;
  width: number;
  height: number;
  bytes: number;
  method: 'cdp' | 'resize' | 'viewport';
  /** PNG height hit MAX_SCREENSHOT_HEIGHT, so the bottom of the page is cut off. */
  truncated: boolean;
}

export interface GraphEdge {
  /** Stable id: `<from>-><to>`. */
  edgeId: string;
  from: string;
  to: string;
  /** Anchor text of the first occurrence of this link on the source page. */
  text: string;
  /** How many times the source page links to the target. */
  count: number;
}

export interface GraphJson {
  root: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  stats: GraphStats;
}

export interface GraphStats {
  nodes: number;
  visited: number;
  errors: number;
  frontier: number;
  leaves: number;
  edges: number;
  maxDepthReached: number;
}

export class LinkGraph {
  readonly root: string;
  readonly #nodes = new Map<string, GraphNode>();
  readonly #edges = new Map<string, GraphEdge>();

  constructor(rootPageId: string) {
    this.root = rootPageId;
  }

  has(pageId: string): boolean {
    return this.#nodes.has(pageId);
  }

  get(pageId: string): GraphNode | undefined {
    return this.#nodes.get(pageId);
  }

  get size(): number {
    return this.#nodes.size;
  }

  /** Insert a node (or return the existing one unchanged). */
  addNode(node: Omit<GraphNode, 'outDegree' | 'inDegree' | 'leaf'> & Partial<Pick<GraphNode, 'outDegree' | 'inDegree' | 'leaf'>>): GraphNode {
    const existing = this.#nodes.get(node.pageId);
    if (existing) return existing;
    const created: GraphNode = { outDegree: 0, inDegree: 0, leaf: false, ...node };
    this.#nodes.set(node.pageId, created);
    return created;
  }

  update(pageId: string, patch: Partial<GraphNode>): GraphNode {
    const node = this.#nodes.get(pageId);
    if (!node) throw new Error(`Unknown node ${pageId}`);
    Object.assign(node, patch);
    return node;
  }

  /** Add (or count) an edge. Returns true when the edge is new. */
  addEdge(from: string, to: string, text: string): boolean {
    const key = `${from}->${to}`;
    const existing = this.#edges.get(key);
    if (existing) {
      existing.count += 1;
      return false;
    }
    this.#edges.set(key, { edgeId: `${from}->${to}`, from, to, text, count: 1 });
    const source = this.#nodes.get(from);
    const target = this.#nodes.get(to);
    if (source) source.outDegree += 1;
    if (target) target.inDegree += 1;
    return true;
  }

  nodes(): GraphNode[] {
    return [...this.#nodes.values()];
  }

  edges(): GraphEdge[] {
    return [...this.#edges.values()];
  }

  outEdges(pageId: string): GraphEdge[] {
    return this.edges().filter((e) => e.from === pageId);
  }

  stats(): GraphStats {
    const nodes = this.nodes();
    return {
      nodes: nodes.length,
      visited: nodes.filter((n) => n.status === 'visited').length,
      errors: nodes.filter((n) => n.status === 'error').length,
      frontier: nodes.filter((n) => n.status === 'frontier').length,
      leaves: nodes.filter((n) => n.leaf).length,
      edges: this.#edges.size,
      maxDepthReached: nodes.filter((n) => n.status !== 'frontier').reduce((m, n) => Math.max(m, n.depth), 0),
    };
  }

  toJSON(): GraphJson {
    return { root: this.root, nodes: this.nodes(), edges: this.edges(), stats: this.stats() };
  }

  /** Graphviz DOT rendering: `dot -Tsvg graph.dot -o graph.svg`. */
  toDot(): string {
    const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const lines = ['digraph crawl {', '  rankdir=LR;', '  node [shape=box, fontname="Helvetica", fontsize=10];'];
    for (const n of this.nodes()) {
      const label = `${n.title ? esc(n.title.slice(0, 40)) + '\\n' : ''}${esc(n.url)}\\ndepth ${n.depth}`;
      const style =
        n.status === 'error'
          ? ', color=red'
          : n.status === 'frontier'
            ? ', style=dashed, color=gray'
            : n.leaf
              ? ', style=filled, fillcolor="#eeeeee"'
              : '';
      lines.push(`  "${n.pageId}" [label="${label}"${n.pageId === this.root ? ', penwidth=2' : ''}${style}];`);
    }
    for (const e of this.edges()) {
      lines.push(`  "${e.from}" -> "${e.to}"${e.count > 1 ? ` [label="×${e.count}"]` : ''};`);
    }
    lines.push('}');
    return lines.join('\n') + '\n';
  }
}
