export interface Config {
  /** TCP port the HTTP server listens on. */
  readonly port: number;
  /** Interface to bind (all interfaces when undefined). */
  readonly host?: string;
  /** Public origin of the relay, without a trailing slash (e.g. https://relay.example.com). */
  readonly publicUrl: string;
  /** The MCP endpoint and OAuth resource identifier: publicUrl + "/mcp". */
  readonly resourceUrl: string;
  /** Shared secret the phone presents on /device; also the OAuth signing root unless signingKey is set. */
  readonly deviceToken: string;
  /**
   * Server-only root of all OAuth signing keys (LEDON_SIGNING_KEY). When undefined the device token
   * is used, so anyone who learns the phone's token could also mint access tokens.
   */
  readonly signingKey?: string;
  /** What the owner types on the OAuth consent page. */
  readonly password: string;
  readonly passwordIsDeviceToken: boolean;
  readonly allowedRedirectUris: readonly string[];
  readonly allowLoopbackRedirects: boolean;
  readonly accessTokenTtlSeconds: number;
  readonly refreshTokenTtlSeconds: number;
  /** Value for Express's "trust proxy" setting. */
  readonly trustProxy: boolean | number | string;
}

export interface LoadedConfig {
  readonly config: Config;
  readonly warnings: readonly string[];
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

export const DEFAULT_PORT = 8787;
export const DEFAULT_REDIRECT_URIS = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
] as const;
export const MIN_DEVICE_TOKEN_LENGTH = 24;
export const MIN_SIGNING_KEY_LENGTH = 32;
export const MIN_PASSWORD_LENGTH = 8;
/** Printed instead of a ready-made secret, so no usable secret ever lands in (hosted) logs. */
export const SECRET_COMMAND = `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`;
const DEFAULT_ACCESS_TTL = 3600;
const DEFAULT_REFRESH_TTL = 30 * 24 * 3600;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1']);
const INSECURE_ISSUER_FLAG = 'MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL';

type Env = Readonly<Record<string, string | undefined>>;

function readEnv(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value === '' ? undefined : value;
}

function parseInteger(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = readEnv(env, name);
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) throw new ConfigError(`${name} must be a whole number, got "${raw}".`);
  const value = Number(raw);
  if (value < min || value > max) throw new ConfigError(`${name} must be between ${min} and ${max}, got ${value}.`);
  return value;
}

function parseBoolean(env: Env, name: string, fallback: boolean): boolean {
  const raw = readEnv(env, name)?.toLowerCase();
  if (raw === undefined) return fallback;
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
  if (['0', 'false', 'no', 'off'].includes(raw)) return false;
  throw new ConfigError(`${name} must be true or false, got "${raw}".`);
}

function parseTrustProxy(env: Env): boolean | number | string {
  const raw = readEnv(env, 'TRUST_PROXY');
  if (raw === undefined) return 1;
  if (/^\d+$/.test(raw)) return Number(raw);
  const lower = raw.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  return raw; // e.g. "loopback, 10.0.0.0/8" — passed to Express as is
}

function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname);
}

function parsePublicUrl(env: Env, port: number, warnings: string[]): string {
  const raw = readEnv(env, 'PUBLIC_URL') ?? `http://localhost:${port}`;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(`PUBLIC_URL is not a valid URL: "${raw}".`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new ConfigError(`PUBLIC_URL must start with https:// (or http:// for local testing), got "${raw}".`);
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ConfigError('PUBLIC_URL must not contain credentials, a query string or a fragment.');
  }
  const path = url.pathname.replace(/\/+$/, '');
  if (path !== '') {
    throw new ConfigError(
      `PUBLIC_URL must be the relay's origin only (like https://relay.example.com), without a path; got "${raw}". ` +
        'Serving the relay under a path prefix is not supported.',
    );
  }
  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) {
    warnings.push(
      `!!! PUBLIC_URL ${url.origin} is plain http:// on a non-loopback host. OAuth tokens and the owner password ` +
        'would cross the network unencrypted, and Claude only connects to https:// servers. Put the relay behind HTTPS.',
    );
    if (readEnv(env, INSECURE_ISSUER_FLAG) === undefined) {
      throw new ConfigError(
        `PUBLIC_URL ${url.origin} is not https://. The MCP SDK refuses a plain-http OAuth issuer except on localhost/127.0.0.1. ` +
          `Use an https:// URL (see README: Fly.io, Caddy, Tailscale Funnel, cloudflared), or, for a throwaway LAN test only, ` +
          `set ${INSECURE_ISSUER_FLAG}=1.`,
      );
    }
  }
  return url.origin;
}

function parseDeviceToken(env: Env): string {
  const token = readEnv(env, 'LEDON_DEVICE_TOKEN');
  const suggestion = `Generate one with: ${SECRET_COMMAND}`;
  if (token === undefined) {
    throw new ConfigError(
      `LEDON_DEVICE_TOKEN is required: a random secret of at least ${MIN_DEVICE_TOKEN_LENGTH} characters that the phone ` +
        `uses to connect. ${suggestion}`,
    );
  }
  if (token.length < MIN_DEVICE_TOKEN_LENGTH) {
    throw new ConfigError(
      `LEDON_DEVICE_TOKEN is too short (${token.length} characters, need at least ${MIN_DEVICE_TOKEN_LENGTH}). ${suggestion}`,
    );
  }
  if (/\s/.test(token)) {
    throw new ConfigError(`LEDON_DEVICE_TOKEN must not contain spaces. ${suggestion}`);
  }
  return token;
}

function parseSigningKey(env: Env, deviceToken: string): string | undefined {
  const key = readEnv(env, 'LEDON_SIGNING_KEY');
  if (key === undefined) return undefined;
  const suggestion = `Generate one with: ${SECRET_COMMAND}`;
  if (key.length < MIN_SIGNING_KEY_LENGTH || /\s/.test(key)) {
    throw new ConfigError(
      `LEDON_SIGNING_KEY must be at least ${MIN_SIGNING_KEY_LENGTH} characters with no spaces. ${suggestion}`,
    );
  }
  if (key === deviceToken) {
    throw new ConfigError(`LEDON_SIGNING_KEY must differ from LEDON_DEVICE_TOKEN, or it adds nothing. ${suggestion}`);
  }
  return key;
}

function parseRedirectUris(env: Env): string[] {
  const raw = readEnv(env, 'LEDON_ALLOWED_REDIRECT_URIS');
  const list = raw === undefined ? [...DEFAULT_REDIRECT_URIS] : raw.split(',').map((item) => item.trim()).filter(Boolean);
  for (const item of list) {
    let url: URL;
    try {
      url = new URL(item);
    } catch {
      throw new ConfigError(`LEDON_ALLOWED_REDIRECT_URIS contains an invalid URL: "${item}".`);
    }
    if (url.hash) throw new ConfigError(`Redirect URI must not contain a fragment: "${item}".`);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) {
      throw new ConfigError(`Redirect URI must be https:// (or http:// on localhost): "${item}".`);
    }
  }
  return list;
}

/** Reads and validates the relay configuration. Throws ConfigError with a readable message. */
export function loadConfig(env: Env): LoadedConfig {
  const warnings: string[] = [];
  const port = parseInteger(env, 'PORT', DEFAULT_PORT, 0, 65535);
  const publicUrl = parsePublicUrl(env, port, warnings);
  const deviceToken = parseDeviceToken(env);
  const explicitPassword = readEnv(env, 'LEDON_PASSWORD');
  if (explicitPassword !== undefined && explicitPassword.length < MIN_PASSWORD_LENGTH) {
    throw new ConfigError(`LEDON_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  const accessTokenTtlSeconds = parseInteger(env, 'LEDON_ACCESS_TOKEN_TTL', DEFAULT_ACCESS_TTL, 60, 30 * 24 * 3600);
  const refreshTokenTtlSeconds = parseInteger(env, 'LEDON_REFRESH_TOKEN_TTL', DEFAULT_REFRESH_TTL, 300, 365 * 24 * 3600);
  const config: Config = {
    port,
    host: readEnv(env, 'HOST'),
    publicUrl,
    resourceUrl: `${publicUrl}/mcp`,
    deviceToken,
    signingKey: parseSigningKey(env, deviceToken),
    password: explicitPassword ?? deviceToken,
    passwordIsDeviceToken: explicitPassword === undefined,
    allowedRedirectUris: parseRedirectUris(env),
    allowLoopbackRedirects: parseBoolean(env, 'LEDON_ALLOW_LOOPBACK_REDIRECTS', true),
    accessTokenTtlSeconds,
    refreshTokenTtlSeconds,
    trustProxy: parseTrustProxy(env),
  };
  if (config.trustProxy === true) {
    warnings.push('TRUST_PROXY=true trusts every X-Forwarded-For hop, so clients can spoof their IP. Prefer a hop count such as 1.');
  }
  return { config, warnings };
}
