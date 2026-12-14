/**
 * Prints an access token for this relay (for MCP Inspector, curl or
 * scripts/smoke.ts), signed exactly like the token endpoint signs them.
 * The relay must run with the same LEDON_DEVICE_TOKEN, LEDON_SIGNING_KEY (if set) and PUBLIC_URL.
 *
 *   LEDON_DEVICE_TOKEN=... [LEDON_SIGNING_KEY=...] PUBLIC_URL=https://relay.example.com npm run token [-- --ttl 600]
 */
import { ConfigError, loadConfig } from '../src/config.js';
import { OAUTH_SCOPE } from '../src/oauth/clients.js';
import { oauthSigningSecret } from '../src/oauth/index.js';
import { signAccessToken } from '../src/oauth/provider.js';
import { BlobSigner } from '../src/oauth/signing.js';

const MIN_TTL = 60;
const MAX_TTL = 30 * 24 * 3600;

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function ttlArgument(argv: readonly string[]): number | undefined {
  const index = argv.indexOf('--ttl');
  if (index < 0) return undefined;
  const raw = argv[index + 1] ?? '';
  const ttl = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!(ttl >= MIN_TTL && ttl <= MAX_TTL)) fail(`--ttl must be a whole number of seconds between ${MIN_TTL} and ${MAX_TTL}.`);
  return ttl;
}

function main(): void {
  if ((process.env.LEDON_DEVICE_TOKEN ?? '').trim() === '') {
    fail("Refusing to mint a token: set LEDON_DEVICE_TOKEN to the relay's device token (and PUBLIC_URL to its public URL).");
  }
  let config;
  try {
    config = loadConfig(process.env).config;
  } catch (error) {
    if (error instanceof ConfigError) fail(error.message);
    throw error;
  }
  const ttl = ttlArgument(process.argv.slice(2)) ?? config.accessTokenTtlSeconds;
  const token = signAccessToken(new BlobSigner(oauthSigningSecret(config)), 'ledon-cli', OAUTH_SCOPE, config, ttl);
  process.stdout.write(`${token}\n`);
  process.stderr.write(`Access token for ${config.resourceUrl}, valid for ${ttl} s. Send it as: Authorization: Bearer <token>\n`);
}

main();
