/** Public API of the v300 link crawler — use it as a library or via `cli.ts`. */
export { ARTIFACT_INDEX, RUN_SCHEMA_VERSION, crawl, defaultRunId, validateCrawlOptions, type ArtifactIndex, type CrawlOptions, type CrawlResult } from './crawler.ts';
export { buildConclusions, leafReasonText, type Conclusion, type ConclusionKind } from './conclusions.ts';
export { CONCLUSION_ID_RE, renderReport } from './report.ts';
export { formatVerification, verifyRun, type VerificationIssue, type VerificationResult } from './verify.ts';
export { LinkGraph, type GraphEdge, type GraphJson, type GraphNode, type GraphStats, type NodeStatus, type ScreenshotInfo } from './graph.ts';
export { FileOutputWriter, MemoryOutputWriter, parseJsonl, pngDimensions, runOutputPaths, screenshotInfo, toJsonl, type LinkRecord, type OutputWriter, type RunOutputPaths } from './output.ts';
export { CRAWL_SCOPES, isCrawlScope, isHttpUrl, isInScope, normalizeUrl, pageIdFor, registrableDomain, type CrawlScope } from './url.ts';
export { LINK_EXTRACT_SCRIPT, decodeEntities, parseHtmlLinks, type PageSnapshot, type RawLink, type ScreenshotMethod } from './extract.ts';
export type { LoaderCloseInfo, PageLoader } from './loaders/types.ts';
export { FetchLoader, type FetchLoaderOptions } from './loaders/fetch-loader.ts';
export { MAX_SCREENSHOT_HEIGHT, PAGE_SIZE_SCRIPT, WebDriverLoader, createLocalDriver, createSauceDriver, type DriverFactory, type DriverLike, type WebDriverLoaderOptions, type WindowRect } from './loaders/webdriver-loader.ts';
export { EXAMPLE_NAME, getJob, jobName, jobUrl, sauceCapabilities, sauceEndpoints, waitForJob, type SauceCredentials, type SauceJob, type SauceSessionConfig } from './sauce.ts';
export { DEFAULT_KEYCHAIN_SERVICE, requireCredentials, resolveCredentials, type KeychainLike, type ResolvedCredentials } from './credentials.ts';
export { buildConfig, CRAWL_TARGETS, DEFAULTS, HELP, loadEnvFiles, parseArgs, type CrawlConfig, type CrawlTarget } from './config.ts';
