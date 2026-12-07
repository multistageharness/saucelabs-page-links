# saucelabs-page-links

Breadth-first link crawler. It loads a site in a Sauce Labs browser (or locally, or with plain HTTP), writes one JSONL file of links per page, and builds a page graph to a configurable depth.

The same tool is meant to be implemented in several languages. Each implementation lives in its own folder under `packages/` and is documented there.

## Packages

| Language | Path | Status |
|---|---|---|
| TypeScript | [`packages/ts`](packages/ts) | Available |
| Python | `packages/py` | Planned |
| Rust | `packages/rust` | Planned |

## Shared concepts

- **Targets:** `sauce` (Sauce Labs browser), `local` (browser on this machine), `fetch` (no browser).
- **Depth and scope:** `depth` is the number of link hops from the start page; scope limits which links are followed (`same-origin`, `same-site`, `any`).
- **Output:** one folder per run containing `run.json`, `nodes.jsonl`, `edges.jsonl` and `pages/<pageId>.jsonl` as the source of truth, plus derived `graph.json`, `graph.dot`, `report.md` and `verification.json`.
- **Credentials:** Sauce Labs credentials come from `SAUCE_USERNAME` / `SAUCE_ACCESS_KEY`, else the macOS keychain.

See each package's README for install, usage and options.
