# saucelabs-page-links

Breadth-first link crawler. It loads a site in a Sauce Labs browser (or locally, or with plain `fetch`), writes one JSONL file of links per page, and builds a page graph to a configurable depth.

The package lives in [`packages/ts`](packages/ts) (`saucelabs-link-crawler`, v3.0.0).

## Requirements

- Node.js >= 22.18.0
- For `--target sauce`: Sauce Labs credentials. `SAUCE_USERNAME` / `SAUCE_ACCESS_KEY` from the environment, else the macOS keychain (service `SAUCE_KEYCHAIN_SERVICE`, default `saucelabs`).

## Quick start

```bash
cd packages/ts
npm install
npm run crawl -- --url https://example.com --depth 1 -v
```

## Targets

| Target | Script | Description |
|---|---|---|
| `fetch` (default) | `npm run crawl:fetch` | No browser; HTTP fetch only |
| `local` | `npm run crawl:local` | Chrome on this machine |
| `sauce` | `npm run crawl:sauce` | Browser on Sauce Labs |

## Options

| Flag | Env | Default | Meaning |
|---|---|---|---|
| `--url` | `CRAWL_URL` | `https://www.google.com/` | Start page |
| `--depth` | `CRAWL_DEPTH` | `1` | Link hops from the start page; `0` = start page only |
| `--max-pages` | `CRAWL_MAX_PAGES` | `25` | Cap on pages loaded per run |
| `--scope` | `CRAWL_SCOPE` | `same-origin` | `same-origin`, `same-site` or `any` |
| `--target` | `CRAWL_TARGET` | `fetch` | `sauce`, `local` or `fetch` |
| `--out` | `CRAWL_OUT_DIR` | `./output` | Output root; one folder per run |
| `--run-id` | | `<host>-<timestamp>` | Run folder name |
| `--no-screenshots` | `CRAWL_SCREENSHOTS=0` | on | Skip full-page screenshots (sauce/local only) |
| `--timeout` | `CRAWL_PAGE_TIMEOUT_MS` | `30000` | Per-page navigation timeout (ms) |
| `--browser`, `--browser-version` | | `chrome`, `latest` | Browser to use |
| `--platform` | | `Windows 11` | Sauce only |
| `--region` | `SAUCE_REGION` | `us-west-1` | Sauce region |
| `--build` | `BUILD_ID` | timestamp | Sauce build ID |
| `-v` | | | Log every page crawled |

## Output

```
<out>/<run-id>/
  run.json  nodes.jsonl  edges.jsonl       source of truth
  pages/<pageId>.jsonl                     links found on each page
  screenshots/<pageId>.png
  graph.json  graph.dot  report.md         derived
  verification.json                        report <-> records proof
```

Re-check or regenerate an existing run:

```bash
node src/cli.ts verify <runDir>   # writes verification.json, exit 1 on issues
node src/cli.ts report <runDir>   # re-render report.md, then verify
```

## Library use

The public API is exported from `src/index.ts` (`crawl`, `renderReport`, `verifyRun`, `LinkGraph`, loaders, Sauce helpers).

## Development

```bash
npm run build      # compile to dist/
npm run typecheck
npm test           # vitest
npm run smoke      # build + --help
```
