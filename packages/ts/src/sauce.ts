/**
 * Sauce Labs specifics — regional endpoints, W3C capabilities, and the two REST
 * calls needed to confirm the job verdict after the session ends.
 *
 * Credentials travel inside `sauce:options`, never in the hub URL, so they cannot
 * leak through error messages or logs that print the server address.
 */

export const EXAMPLE_NAME = 'v300-link-crawler';

export interface SauceCredentials {
  username: string;
  accessKey: string;
}

export interface SauceSessionConfig extends SauceCredentials {
  region: string;
  browserName: string;
  browserVersion: string;
  platformName: string;
  build: string;
  /** Job name shown in the Sauce dashboard. */
  name: string;
  tags?: string[];
}

export function sauceEndpoints(region: string): { hub: string; webdriverHost: string; api: string; app: string } {
  if (!/^[a-z]+-[a-z]+-\d+$/.test(region ?? '')) {
    throw new Error(`Invalid SAUCE_REGION "${region}" (expected e.g. us-west-1, us-east-4, eu-central-1)`);
  }
  const webdriverHost = `ondemand.${region}.saucelabs.com`;
  return {
    webdriverHost,
    hub: `https://${webdriverHost}/wd/hub`,
    api: `https://api.${region}.saucelabs.com`,
    app: region === 'us-west-1' ? 'https://app.saucelabs.com' : `https://app.${region}.saucelabs.com`,
  };
}

/** Job name as it appears in the dashboard: "v300-link-crawler: www.google.com depth=1". */
export function jobName(startUrl: string, maxDepth: number): string {
  let host = startUrl;
  try {
    host = new URL(startUrl).hostname;
  } catch {
    /* keep raw */
  }
  return `${EXAMPLE_NAME}: ${host} depth=${maxDepth}`;
}

export function sauceCapabilities(cfg: SauceSessionConfig): Record<string, unknown> {
  return {
    browserName: cfg.browserName,
    browserVersion: cfg.browserVersion,
    platformName: cfg.platformName,
    'sauce:options': {
      username: cfg.username,
      accessKey: cfg.accessKey,
      name: cfg.name,
      build: cfg.build,
      tags: cfg.tags ?? [EXAMPLE_NAME, cfg.browserName],
    },
  };
}

export interface SauceJob {
  id: string;
  status?: string;
  passed?: boolean | null;
  name?: string;
  [key: string]: unknown;
}

function authHeader({ username, accessKey }: SauceCredentials): string {
  return 'Basic ' + Buffer.from(`${username}:${accessKey}`).toString('base64');
}

/** GET /rest/v1/{username}/jobs/{id} */
export async function getJob(creds: SauceCredentials, region: string, jobId: string, fetchImpl: typeof fetch = fetch): Promise<SauceJob> {
  const { api } = sauceEndpoints(region);
  const res = await fetchImpl(`${api}/rest/v1/${encodeURIComponent(creds.username)}/jobs/${encodeURIComponent(jobId)}`, {
    headers: { Authorization: authHeader(creds) },
  });
  if (!res.ok) throw new Error(`GET job ${jobId} failed: HTTP ${res.status}`);
  return (await res.json()) as SauceJob;
}

/** Poll until Sauce reports the job finished (status "complete") or time runs out. */
export async function waitForJob(
  creds: SauceCredentials,
  region: string,
  jobId: string,
  { timeoutMs = 60_000, intervalMs = 3_000, fetchImpl = fetch, sleep = defaultSleep }: { timeoutMs?: number; intervalMs?: number; fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {},
): Promise<SauceJob> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let job: SauceJob | undefined;
    try {
      job = await getJob(creds, region, jobId, fetchImpl);
    } catch (err) {
      // The jobs API occasionally answers 5xx right after a session ends; retry until the deadline.
      const message = err instanceof Error ? err.message : String(err);
      if (!/HTTP 5\d\d/.test(message) || Date.now() > deadline) throw err;
    }
    if (job && (job.status === 'complete' || Date.now() > deadline)) return job;
    await sleep(intervalMs);
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function jobUrl(region: string, jobId: string): string {
  return `${sauceEndpoints(region).app}/tests/${jobId}`;
}
