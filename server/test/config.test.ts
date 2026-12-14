import { describe, expect, it } from 'vitest';
import { ConfigError, DEFAULT_REDIRECT_URIS, loadConfig, SECRET_COMMAND } from '../src/config.js';

const TOKEN = 'abcdefghijklmnopqrstuvwxyz0123';

function load(env: Record<string, string>) {
  return loadConfig({ LEDON_DEVICE_TOKEN: TOKEN, ...env });
}

function errorOf(env: Record<string, string | undefined>): string {
  try {
    loadConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as Error).message;
  }
  throw new Error('expected a ConfigError');
}

describe('loadConfig', () => {
  it('applies the documented defaults', () => {
    const { config, warnings } = load({});
    expect(config).toMatchObject({
      port: 8787,
      publicUrl: 'http://localhost:8787',
      resourceUrl: 'http://localhost:8787/mcp',
      password: TOKEN,
      passwordIsDeviceToken: true,
      allowedRedirectUris: [...DEFAULT_REDIRECT_URIS],
      allowLoopbackRedirects: true,
      accessTokenTtlSeconds: 3600,
      refreshTokenTtlSeconds: 30 * 24 * 3600,
      trustProxy: 1,
    });
    expect(warnings).toEqual([]);
  });

  it('requires a device token and says how to generate one, without printing a usable secret', () => {
    const missing = errorOf({});
    expect(missing).toContain('LEDON_DEVICE_TOKEN is required');
    expect(missing).toContain(SECRET_COMMAND);
    expect(missing).not.toMatch(/[A-Za-z0-9_-]{40,}/);
    const short = errorOf({ LEDON_DEVICE_TOKEN: 'short' });
    expect(short).toContain('too short');
    expect(short).toContain(SECRET_COMMAND);
  });

  it('accepts an optional separate signing key and validates it', () => {
    expect(load({}).config.signingKey).toBeUndefined();
    const key = 'k'.repeat(32);
    expect(load({ LEDON_SIGNING_KEY: key }).config.signingKey).toBe(key);
    expect(errorOf({ LEDON_DEVICE_TOKEN: TOKEN, LEDON_SIGNING_KEY: 'too-short' })).toContain('at least 32 characters');
    expect(errorOf({ LEDON_DEVICE_TOKEN: TOKEN, LEDON_SIGNING_KEY: `${'k'.repeat(20)} ${'k'.repeat(20)}` })).toContain('no spaces');
    const same = 'd'.repeat(40);
    expect(errorOf({ LEDON_DEVICE_TOKEN: same, LEDON_SIGNING_KEY: same })).toContain('must differ');
  });

  it('validates the password, port, TTLs and booleans', () => {
    expect(errorOf({ LEDON_DEVICE_TOKEN: TOKEN, LEDON_PASSWORD: 'short' })).toContain('LEDON_PASSWORD');
    expect(errorOf({ LEDON_DEVICE_TOKEN: TOKEN, PORT: 'abc' })).toContain('PORT');
    expect(errorOf({ LEDON_DEVICE_TOKEN: TOKEN, LEDON_ACCESS_TOKEN_TTL: '5' })).toContain('LEDON_ACCESS_TOKEN_TTL');
    expect(errorOf({ LEDON_DEVICE_TOKEN: TOKEN, LEDON_ALLOW_LOOPBACK_REDIRECTS: 'maybe' })).toContain('true or false');
    const { config } = load({ LEDON_PASSWORD: 'a long password', PORT: '9000', LEDON_ALLOW_LOOPBACK_REDIRECTS: 'false', TRUST_PROXY: '2' });
    expect(config).toMatchObject({ password: 'a long password', passwordIsDeviceToken: false, port: 9000, allowLoopbackRedirects: false, trustProxy: 2 });
  });

  it('normalises PUBLIC_URL and rejects paths', () => {
    expect(load({ PUBLIC_URL: 'https://relay.example.com/' }).config.resourceUrl).toBe('https://relay.example.com/mcp');
    expect(errorOf({ LEDON_DEVICE_TOKEN: TOKEN, PUBLIC_URL: 'https://example.com/ledon' })).toContain('without a path');
    expect(errorOf({ LEDON_DEVICE_TOKEN: TOKEN, PUBLIC_URL: 'ftp://example.com' })).toContain('https://');
  });

  it('refuses plain http on a public host unless the SDK override is set, and then warns', () => {
    expect(errorOf({ LEDON_DEVICE_TOKEN: TOKEN, PUBLIC_URL: 'http://relay.example.com' })).toContain('MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL');
    const { warnings } = load({ PUBLIC_URL: 'http://192.168.1.20:8787', MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL: '1' });
    expect(warnings.join(' ')).toContain('plain http://');
  });

  it('parses the redirect allowlist', () => {
    const { config } = load({ LEDON_ALLOWED_REDIRECT_URIS: ' https://a.example/cb , https://b.example/cb ' });
    expect(config.allowedRedirectUris).toEqual(['https://a.example/cb', 'https://b.example/cb']);
    expect(errorOf({ LEDON_DEVICE_TOKEN: TOKEN, LEDON_ALLOWED_REDIRECT_URIS: 'http://evil.example/cb' })).toContain('https://');
  });
});
