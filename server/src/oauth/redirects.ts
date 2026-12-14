/**
 * Which redirect URIs a client may register: an exact-match allowlist, plus
 * (optionally) http://localhost:<any port>/... and http://127.0.0.1:<any port>/...
 * for local MCP clients such as MCP Inspector and Claude Code.
 */
export interface RedirectPolicy {
  readonly allowed: readonly string[];
  readonly allowLoopback: boolean;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1']);
const MAX_REDIRECT_URI_LENGTH = 2048;

export function isLoopbackRedirect(uri: string): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname) && !url.username && !url.password && !url.hash;
}

export function isRedirectAllowed(uri: string, policy: RedirectPolicy): boolean {
  if (uri.length > MAX_REDIRECT_URI_LENGTH) return false;
  if (policy.allowed.includes(uri)) return true;
  return policy.allowLoopback && isLoopbackRedirect(uri);
}
