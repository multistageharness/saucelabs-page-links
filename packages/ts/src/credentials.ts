/**
 * Sauce Labs credentials: environment first, then the macOS keychain
 * (`macos-keychain-env`, items keychain://<service>/SAUCE_USERNAME and
 * keychain://<service>/SAUCE_ACCESS_KEY). Values are never logged; only the
 * source is reported. Same convention as v200.
 */

import type { SauceCredentials } from './sauce.ts';

export const DEFAULT_KEYCHAIN_SERVICE = 'saucelabs';

export type CredentialSource = 'env' | 'keychain' | 'none';

/** Minimal keychain surface (the real `macos-keychain-env` client satisfies it; tests stub it). */
export interface KeychainLike {
  get(ref: string, options: { optional: true; timeoutMs?: number }): Promise<string | undefined>;
}

export interface ResolveCredentialsOptions {
  env?: NodeJS.ProcessEnv;
  useKeychain?: boolean;
  keychainService?: string;
  keychain?: KeychainLike;
  keychainTimeoutMs?: number;
}

export interface ResolvedCredentials {
  credentials: SauceCredentials | null;
  source: { username: CredentialSource; accessKey: CredentialSource };
}

async function defaultKeychain(): Promise<KeychainLike | null> {
  if (process.platform !== 'darwin') return null;
  try {
    const mod = await import('macos-keychain-env');
    return mod.createKeychain();
  } catch {
    return null;
  }
}

export async function resolveCredentials(opts: ResolveCredentialsOptions = {}): Promise<ResolvedCredentials> {
  const env = opts.env ?? process.env;
  const service = opts.keychainService ?? env.SAUCE_KEYCHAIN_SERVICE ?? DEFAULT_KEYCHAIN_SERVICE;
  let username = env.SAUCE_USERNAME?.trim() || undefined;
  let accessKey = env.SAUCE_ACCESS_KEY?.trim() || undefined;
  const source: ResolvedCredentials['source'] = {
    username: username ? 'env' : 'none',
    accessKey: accessKey ? 'env' : 'none',
  };

  if ((!username || !accessKey) && opts.useKeychain !== false) {
    const keychain = opts.keychain ?? (await defaultKeychain());
    if (keychain) {
      const lookup = async (account: string) => {
        try {
          return await keychain.get(`keychain://${service}/${account}`, { optional: true, timeoutMs: opts.keychainTimeoutMs ?? 15_000 });
        } catch {
          return undefined;
        }
      };
      if (!username) {
        username = (await lookup('SAUCE_USERNAME'))?.trim() || undefined;
        if (username) source.username = 'keychain';
      }
      if (!accessKey) {
        accessKey = (await lookup('SAUCE_ACCESS_KEY'))?.trim() || undefined;
        if (accessKey) source.accessKey = 'keychain';
      }
    }
  }

  return { credentials: username && accessKey ? { username, accessKey } : null, source };
}

/** Same as resolveCredentials but throws a clear, secret-free error when anything is missing. */
export async function requireCredentials(opts: ResolveCredentialsOptions = {}): Promise<SauceCredentials> {
  const { credentials, source } = await resolveCredentials(opts);
  if (!credentials) {
    const missing = [source.username === 'none' && 'SAUCE_USERNAME', source.accessKey === 'none' && 'SAUCE_ACCESS_KEY'].filter(Boolean);
    const service = opts.keychainService ?? (opts.env ?? process.env).SAUCE_KEYCHAIN_SERVICE ?? DEFAULT_KEYCHAIN_SERVICE;
    throw new Error(
      [
        `Missing Sauce Labs credential(s): ${missing.join(', ')}.`,
        `Looked in the environment, then in the macOS keychain (${missing.map((m) => `keychain://${service}/${m}`).join(', ')}).`,
        'To store them in the keychain once (hidden prompt, nothing echoed), from v300/:',
        '    make keychain-set        # = npx keychain-env set ' + service + ' SAUCE_USERNAME / SAUCE_ACCESS_KEY',
        '    make keychain-status     # confirms both items are present without printing them',
        'Or export SAUCE_USERNAME and SAUCE_ACCESS_KEY as environment variables. Full guide: v300/docs/KEYCHAIN_SETUP.md',
      ].join('\n'),
    );
  }
  return credentials;
}
