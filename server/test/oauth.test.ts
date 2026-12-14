import { afterEach, describe, expect, it } from 'vitest';
import type { RelayOptions } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { clientFingerprint } from '../src/oauth/clients.js';
import { signAccessToken } from '../src/oauth/provider.js';
import { BlobSigner } from '../src/oauth/signing.js';
import {
  CLAUDE_CALLBACK,
  DEVICE_TOKEN,
  PASSWORD,
  PUBLIC_URL,
  captureLogger,
  pkcePair,
  startRelay,
  testConfig,
  type RunningRelay,
} from './helpers.js';

interface Client {
  client_id: string;
  client_secret?: string;
  client_secret_expires_at?: number;
  client_name?: string;
  redirect_uris: string[];
  token_endpoint_auth_method: string;
}

interface Tokens {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  scope: string;
}

interface AuthParams {
  challenge: string;
  state?: string;
  redirectUri?: string;
  resource?: string;
}

const RESOURCE = `${PUBLIC_URL}/mcp`;
const relays: RunningRelay[] = [];

async function relayWith(options: Partial<RelayOptions> = {}): Promise<RunningRelay> {
  const running = await startRelay(options);
  relays.push(running);
  return running;
}

afterEach(async () => {
  await Promise.all(relays.splice(0).map((running) => running.close()));
});

function postForm(url: string, form: Record<string, string>, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(form),
  });
}

function register(baseUrl: string, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${baseUrl}/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

async function registerClient(baseUrl: string, overrides: Record<string, unknown> = {}): Promise<Client> {
  const res = await register(baseUrl, {
    client_name: 'Claude',
    redirect_uris: [CLAUDE_CALLBACK],
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    ...overrides,
  });
  expect(res.status).toBe(201);
  return (await res.json()) as Client;
}

function authorizeUrl(baseUrl: string, client: Client, params: AuthParams): string {
  const url = new URL(`${baseUrl}/authorize`);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', client.client_id);
  url.searchParams.set('redirect_uri', params.redirectUri ?? client.redirect_uris[0] ?? '');
  url.searchParams.set('code_challenge', params.challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  if (params.state !== undefined) url.searchParams.set('state', params.state);
  if (params.resource !== undefined) url.searchParams.set('resource', params.resource);
  return url.href;
}

async function consentRequest(baseUrl: string, client: Client, params: AuthParams): Promise<string> {
  const res = await fetch(authorizeUrl(baseUrl, client, params), { redirect: 'manual' });
  expect(res.status).toBe(200);
  const match = /name="request" value="([^"]+)"/.exec(await res.text());
  if (!match?.[1]) throw new Error('no consent request on the page');
  return match[1];
}

function decide(baseUrl: string, form: Record<string, string>, ip?: string): Promise<Response> {
  return postForm(`${baseUrl}/authorize/decide`, form, ip === undefined ? {} : { 'X-Forwarded-For': ip });
}

async function approve(baseUrl: string, client: Client, params: AuthParams): Promise<URL> {
  const request = await consentRequest(baseUrl, client, params);
  const res = await decide(baseUrl, { request, password: PASSWORD, decision: 'approve' });
  expect(res.status).toBe(302);
  return new URL(res.headers.get('location') ?? '');
}

async function codeFor(baseUrl: string, client: Client): Promise<{ code: string; verifier: string }> {
  const { verifier, challenge } = pkcePair();
  const location = await approve(baseUrl, client, { challenge, state: 'xyz' });
  return { code: location.searchParams.get('code') ?? '', verifier };
}

function exchange(baseUrl: string, client: Client, code: string, verifier: string, extra: Record<string, string> = {}): Promise<Response> {
  return postForm(`${baseUrl}/token`, {
    grant_type: 'authorization_code',
    client_id: client.client_id,
    code,
    code_verifier: verifier,
    redirect_uri: client.redirect_uris[0] ?? '',
    ...extra,
  });
}

async function tokensFor(baseUrl: string, client: Client): Promise<Tokens> {
  const { code, verifier } = await codeFor(baseUrl, client);
  const res = await exchange(baseUrl, client, code, verifier, { resource: RESOURCE });
  expect(res.status).toBe(200);
  return (await res.json()) as Tokens;
}

function mcpInitialize(baseUrl: string, token: string): Promise<Response> {
  return fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } },
    }),
  });
}

async function errorCode(res: Response): Promise<string> {
  return ((await res.json()) as { error: string }).error;
}

function refresh(baseUrl: string, client: Client, refreshToken: string): Promise<Response> {
  return postForm(`${baseUrl}/token`, { grant_type: 'refresh_token', client_id: client.client_id, refresh_token: refreshToken });
}

async function refreshed(baseUrl: string, client: Client, refreshToken: string): Promise<Tokens> {
  const res = await refresh(baseUrl, client, refreshToken);
  expect(res.status).toBe(200);
  return (await res.json()) as Tokens;
}

/** RFC 6749 section 5.2: an unusable grant is invalid_grant, never invalid_request or server_error. */
async function expectInvalidGrant(res: Response): Promise<void> {
  expect(res.status).toBe(400);
  expect(await errorCode(res)).toBe('invalid_grant');
}

/** A copy of a signed blob with its payload changed (the signature no longer matches). */
function tampered(blob: string): string {
  const [payload = '', tag = ''] = blob.split('.');
  return `${payload.slice(0, -2)}${payload.endsWith('A') ? 'BB' : 'AA'}.${tag}`;
}

describe('OAuth metadata and the protected resource', () => {
  it('serves authorization server metadata with issuer = PUBLIC_URL', async () => {
    const { baseUrl } = await relayWith();
    const res = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      issuer: `${PUBLIC_URL}/`,
      authorization_endpoint: `${PUBLIC_URL}/authorize`,
      token_endpoint: `${PUBLIC_URL}/token`,
      registration_endpoint: `${PUBLIC_URL}/register`,
      revocation_endpoint: `${PUBLIC_URL}/revoke`,
      response_types_supported: ['code'],
      code_challenge_methods_supported: ['S256'],
      scopes_supported: ['browser'],
    });
  });

  it('serves path-aware protected resource metadata for /mcp', async () => {
    const { baseUrl } = await relayWith();
    const res = await fetch(`${baseUrl}/.well-known/oauth-protected-resource/mcp`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ resource: RESOURCE, authorization_servers: [`${PUBLIC_URL}/`], scopes_supported: ['browser'] });
  });

  it('answers /mcp without a token with 401 pointing at the resource metadata', async () => {
    const { baseUrl } = await relayWith();
    const res = await fetch(`${baseUrl}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain(`resource_metadata="${PUBLIC_URL}/.well-known/oauth-protected-resource/mcp"`);
  });
});

describe('Dynamic client registration', () => {
  it('registers the claude.ai callback as a public client', async () => {
    const { baseUrl } = await relayWith();
    const client = await registerClient(baseUrl);
    expect(client.client_id.length).toBeGreaterThan(40);
    expect(client.client_secret).toBeUndefined();
    expect(client).toMatchObject({ token_endpoint_auth_method: 'none', redirect_uris: [CLAUDE_CALLBACK], client_name: 'Claude' });
  });

  it('accepts loopback redirect URIs on any port', async () => {
    const { baseUrl } = await relayWith();
    await registerClient(baseUrl, { redirect_uris: ['http://localhost:6274/oauth/callback'] });
    await registerClient(baseUrl, { redirect_uris: ['http://127.0.0.1:33418/callback'] });
  });

  it('rejects redirect URIs outside the allowlist', async () => {
    const { baseUrl } = await relayWith();
    for (const redirect_uris of [['https://evil.example/cb'], [CLAUDE_CALLBACK, 'https://evil.example/cb'], ['https://claude.ai/other']]) {
      const res = await register(baseUrl, { client_name: 'Evil', redirect_uris, token_endpoint_auth_method: 'none' });
      expect(res.status).toBe(400);
      expect(await errorCode(res)).toBe('invalid_redirect_uri');
    }
  });

  it('rejects loopback redirects when LEDON_ALLOW_LOOPBACK_REDIRECTS is off', async () => {
    const { baseUrl } = await relayWith({ config: testConfig({ allowLoopbackRedirects: false }) });
    const res = await register(baseUrl, { redirect_uris: ['http://localhost:6274/oauth/callback'], token_endpoint_auth_method: 'none' });
    expect(res.status).toBe(400);
  });

  it('gives a confidential client a stable derived secret that /token requires', async () => {
    const { baseUrl } = await relayWith();
    const client = await registerClient(baseUrl, { token_endpoint_auth_method: 'client_secret_post' });
    expect(client.client_secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(client.client_secret_expires_at).toBe(0);
    const { code, verifier } = await codeFor(baseUrl, client);
    const without = await exchange(baseUrl, client, code, verifier);
    expect(without.status).toBe(400);
    expect(await errorCode(without)).toBe('invalid_client');
    const wrong = await exchange(baseUrl, client, code, verifier, { client_secret: 'x'.repeat(43) });
    expect(await errorCode(wrong)).toBe('invalid_client');
    const ok = await exchange(baseUrl, client, code, verifier, { client_secret: client.client_secret ?? '' });
    expect(ok.status).toBe(200);
  });
});

describe('Consent page', () => {
  it('renders an escaped consent page with strict security headers', async () => {
    const { baseUrl } = await relayWith();
    const client = await registerClient(baseUrl, { client_name: '<script>alert("x")</script>' });
    const res = await fetch(authorizeUrl(baseUrl, client, { challenge: pkcePair().challenge, state: 's1' }));
    expect(res.status).toBe(200);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("form-action 'self' https://claude.ai");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const html = await res.text();
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('wants to control the browser on your phone');
    expect(html).toContain('claude.ai');
  });

  it('refuses unknown clients and unregistered redirect URIs without redirecting', async () => {
    const { baseUrl } = await relayWith();
    const client = await registerClient(baseUrl);
    const forged = { ...client, client_id: `${client.client_id.slice(0, -2)}xx` };
    expect((await fetch(authorizeUrl(baseUrl, forged, { challenge: pkcePair().challenge }), { redirect: 'manual' })).status).toBe(400);
    const other = await fetch(authorizeUrl(baseUrl, client, { challenge: pkcePair().challenge, redirectUri: 'https://claude.com/api/mcp/auth_callback' }), {
      redirect: 'manual',
    });
    expect(other.status).toBe(400);
  });

  it('redirects with invalid_target when the resource is not this server', async () => {
    const { baseUrl } = await relayWith();
    const client = await registerClient(baseUrl);
    const res = await fetch(authorizeUrl(baseUrl, client, { challenge: pkcePair().challenge, state: 'st', resource: 'https://other.example/mcp' }), {
      redirect: 'manual',
    });
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get('location') ?? '');
    expect(location.searchParams.get('error')).toBe('invalid_target');
    expect(location.searchParams.get('state')).toBe('st');
  });

  it('redirects with access_denied and the state on Deny', async () => {
    const { baseUrl } = await relayWith();
    const client = await registerClient(baseUrl);
    const request = await consentRequest(baseUrl, client, { challenge: pkcePair().challenge, state: 'deny-state' });
    const res = await decide(baseUrl, { request, password: '', decision: 'deny' });
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get('location') ?? '');
    expect(location.origin + location.pathname).toBe(CLAUDE_CALLBACK);
    expect(location.searchParams.get('error')).toBe('access_denied');
    expect(location.searchParams.get('state')).toBe('deny-state');
  });

  it('re-renders on a wrong password, then answers 429 after 5 failures from one IP', async () => {
    const { baseUrl } = await relayWith();
    const client = await registerClient(baseUrl);
    const request = await consentRequest(baseUrl, client, { challenge: pkcePair().challenge });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const res = await decide(baseUrl, { request, password: 'wrong password', decision: 'approve' }, '203.0.113.7');
      expect(res.status).toBe(401);
      expect(await res.text()).toContain('Wrong password');
    }
    const blocked = await decide(baseUrl, { request, password: PASSWORD, decision: 'approve' }, '203.0.113.7');
    expect(blocked.status).toBe(429);
    const otherIp = await decide(baseUrl, { request, password: PASSWORD, decision: 'approve' }, '198.51.100.9');
    expect(otherIp.status).toBe(302);
  });

  it('blocks everyone after 30 failures in an hour', async () => {
    const { baseUrl } = await relayWith();
    const client = await registerClient(baseUrl);
    const request = await consentRequest(baseUrl, client, { challenge: pkcePair().challenge });
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const res = await decide(baseUrl, { request, password: 'nope-nope', decision: 'approve' }, `192.0.2.${attempt % 6}`);
      expect(res.status).toBe(401);
    }
    const res = await decide(baseUrl, { request, password: PASSWORD, decision: 'approve' }, '198.51.100.200');
    expect(res.status).toBe(429);
  });

  it('redirects with a code and the state on the right password', async () => {
    const { baseUrl } = await relayWith();
    const client = await registerClient(baseUrl);
    const location = await approve(baseUrl, client, { challenge: pkcePair().challenge, state: 'state-123' });
    expect(location.origin + location.pathname).toBe(CLAUDE_CALLBACK);
    expect(location.searchParams.get('code')).toMatch(/\./);
    expect(location.searchParams.get('state')).toBe('state-123');
  });

  it('rejects a consent request that is tampered with or expired', async () => {
    let clock = Date.now();
    const { baseUrl } = await relayWith({ now: () => clock });
    const client = await registerClient(baseUrl);
    const request = await consentRequest(baseUrl, client, { challenge: pkcePair().challenge });
    const tampered = await decide(baseUrl, { request: `${request.slice(0, -3)}AAA`, password: PASSWORD, decision: 'approve' });
    expect(tampered.status).toBe(400);
    clock += 11 * 60_000;
    const expired = await decide(baseUrl, { request, password: PASSWORD, decision: 'approve' });
    expect(expired.status).toBe(400);
    expect(await expired.text()).toContain('expired');
  });
});

describe('Token endpoint', () => {
  it('exchanges a code with the right PKCE verifier for working tokens', async () => {
    const { baseUrl } = await relayWith();
    const client = await registerClient(baseUrl);
    const tokens = await tokensFor(baseUrl, client);
    expect(tokens).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'browser' });
    expect(tokens.refresh_token).not.toBe(tokens.access_token);
    const res = await mcpInitialize(baseUrl, tokens.access_token);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('"name":"ledon"');
  });

  it('rejects a wrong verifier, a reused code and a wrong redirect_uri', async () => {
    const { baseUrl } = await relayWith();
    const client = await registerClient(baseUrl, { redirect_uris: [CLAUDE_CALLBACK, 'https://claude.com/api/mcp/auth_callback'] });
    const { code, verifier } = await codeFor(baseUrl, client);

    const wrongVerifier = await exchange(baseUrl, client, code, pkcePair().verifier);
    expect(wrongVerifier.status).toBe(400);
    expect(await errorCode(wrongVerifier)).toBe('invalid_grant');

    const wrongRedirect = await exchange(baseUrl, client, code, verifier, { redirect_uri: 'https://claude.com/api/mcp/auth_callback' });
    expect(await errorCode(wrongRedirect)).toBe('invalid_grant');

    expect((await exchange(baseUrl, client, code, verifier)).status).toBe(200);
    const reused = await exchange(baseUrl, client, code, verifier);
    expect(reused.status).toBe(400);
    expect(await errorCode(reused)).toBe('invalid_grant');
  });

  it("rejects another client's code and a wrong resource", async () => {
    const { baseUrl } = await relayWith();
    const client = await registerClient(baseUrl);
    const intruder = await registerClient(baseUrl, { client_name: 'Other' });
    const { code, verifier } = await codeFor(baseUrl, client);
    expect(await errorCode(await exchange(baseUrl, intruder, code, verifier))).toBe('invalid_grant');
    const wrongResource = await exchange(baseUrl, client, code, verifier, { resource: 'https://other.example/mcp' });
    expect(wrongResource.status).toBe(400);
    expect(await errorCode(wrongResource)).toBe('invalid_target');
  });

  it('refreshes and rotates the refresh token', async () => {
    const { baseUrl } = await relayWith();
    const client = await registerClient(baseUrl);
    const tokens = await tokensFor(baseUrl, client);
    const res = await postForm(`${baseUrl}/token`, { grant_type: 'refresh_token', client_id: client.client_id, refresh_token: tokens.refresh_token });
    expect(res.status).toBe(200);
    const refreshed = (await res.json()) as Tokens;
    expect(refreshed.refresh_token).not.toBe(tokens.refresh_token);
    expect(refreshed.access_token).not.toBe(tokens.access_token);
    expect((await mcpInitialize(baseUrl, refreshed.access_token)).status).toBe(200);

    const accessAsRefresh = await postForm(`${baseUrl}/token`, { grant_type: 'refresh_token', client_id: client.client_id, refresh_token: tokens.access_token });
    expect(await errorCode(accessAsRefresh)).toBe('invalid_grant');
    const badScope = await postForm(`${baseUrl}/token`, {
      grant_type: 'refresh_token',
      client_id: client.client_id,
      refresh_token: tokens.refresh_token,
      scope: 'admin',
    });
    expect(await errorCode(badScope)).toBe('invalid_scope');
  });

  it('rejects tampered, mistyped and expired access tokens', async () => {
    const { baseUrl } = await relayWith();
    const client = await registerClient(baseUrl);
    const tokens = await tokensFor(baseUrl, client);
    const [payload = '', tag = ''] = tokens.access_token.split('.');
    const tampered = `${payload.slice(0, -2)}${payload.endsWith('A') ? 'BB' : 'AA'}.${tag}`;
    expect((await mcpInitialize(baseUrl, tampered)).status).toBe(401);
    expect((await mcpInitialize(baseUrl, tokens.refresh_token)).status).toBe(401);
    const stale = new BlobSigner(DEVICE_TOKEN, () => Date.now() - 2 * 3600_000);
    const expired = signAccessToken(stale, 'some-client', 'browser', testConfig());
    expect((await mcpInitialize(baseUrl, expired)).status).toBe(401);
    const otherAudience = signAccessToken(new BlobSigner(DEVICE_TOKEN), 'c', 'browser', testConfig({ resourceUrl: 'https://other.example/mcp' }));
    expect((await mcpInitialize(baseUrl, otherAudience)).status).toBe(401);
  });

  it('stops accepting tokens and clients after the device token is rotated', async () => {
    const first = await relayWith();
    const client = await registerClient(first.baseUrl);
    const tokens = await tokensFor(first.baseUrl, client);
    expect((await mcpInitialize(first.baseUrl, tokens.access_token)).status).toBe(200);

    const rotated = await relayWith({ config: testConfig({ deviceToken: 'rotated-device-token-abcdefghijklmnop' }) });
    expect((await mcpInitialize(rotated.baseUrl, tokens.access_token)).status).toBe(401);
    const res = await fetch(authorizeUrl(rotated.baseUrl, client, { challenge: pkcePair().challenge }), { redirect: 'manual' });
    expect(res.status).toBe(400);
    const refresh = await postForm(`${rotated.baseUrl}/token`, { grant_type: 'refresh_token', client_id: client.client_id, refresh_token: tokens.refresh_token });
    expect(await errorCode(refresh)).toBe('invalid_client');
  });

  it('survives a restart with the same device token (stateless)', async () => {
    const first = await relayWith();
    const client = await registerClient(first.baseUrl);
    const tokens = await tokensFor(first.baseUrl, client);
    const second = await relayWith();
    expect((await mcpInitialize(second.baseUrl, tokens.access_token)).status).toBe(200);
    const res = await postForm(`${second.baseUrl}/token`, { grant_type: 'refresh_token', client_id: client.client_id, refresh_token: tokens.refresh_token });
    expect(res.status).toBe(200);
  });

  it('revokes the whole sign-in on /revoke and quietly ignores tokens it cannot revoke', async () => {
    const { baseUrl } = await relayWith();
    const client = await registerClient(baseUrl);
    const tokens = await tokensFor(baseUrl, client);
    const res = await postForm(`${baseUrl}/revoke`, { client_id: client.client_id, token: tokens.refresh_token });
    expect(res.status).toBe(200);
    await expectInvalidGrant(await refresh(baseUrl, client, tokens.refresh_token));
    expect((await mcpInitialize(baseUrl, tokens.access_token)).status).toBe(401);

    const viaAccess = await tokensFor(baseUrl, client);
    const revokeAccess = await postForm(`${baseUrl}/revoke`, { client_id: client.client_id, token: viaAccess.access_token, token_type_hint: 'access_token' });
    expect(revokeAccess.status).toBe(200);
    expect((await mcpInitialize(baseUrl, viaAccess.access_token)).status).toBe(401);
    await expectInvalidGrant(await refresh(baseUrl, client, viaAccess.refresh_token));

    const intruder = await registerClient(baseUrl, { client_name: 'Other' });
    const kept = await tokensFor(baseUrl, client);
    expect((await postForm(`${baseUrl}/revoke`, { client_id: intruder.client_id, token: kept.refresh_token })).status).toBe(200);
    expect((await postForm(`${baseUrl}/revoke`, { client_id: client.client_id, token: 'not-a-token' })).status).toBe(200);
    await refreshed(baseUrl, client, kept.refresh_token);
  });
});

describe('Refresh token rotation with reuse detection', () => {
  it('accepts the previous refresh token again for 60 s, then treats it as reuse and revokes the sign-in', async () => {
    let clock = Date.now();
    const { baseUrl } = await relayWith({ now: () => clock });
    const client = await registerClient(baseUrl);
    const first = await tokensFor(baseUrl, client);
    const second = await refreshed(baseUrl, client, first.refresh_token);
    clock += 30_000;
    // The client never got the answer above and retries with the same token.
    const retried = await refreshed(baseUrl, client, first.refresh_token);
    expect(retried.refresh_token).not.toBe(second.refresh_token);
    expect((await mcpInitialize(baseUrl, retried.access_token)).status).toBe(200);
    clock += 31_000;
    await expectInvalidGrant(await refresh(baseUrl, client, first.refresh_token));
    // Reuse revokes the family: the newest refresh tokens and the access tokens stop working too.
    await expectInvalidGrant(await refresh(baseUrl, client, second.refresh_token));
    await expectInvalidGrant(await refresh(baseUrl, client, retried.refresh_token));
    expect((await mcpInitialize(baseUrl, second.access_token)).status).toBe(401);
    expect((await mcpInitialize(baseUrl, retried.access_token)).status).toBe(401);
  });

  it('treats an older generation as reuse at once and revokes only that sign-in', async () => {
    const { baseUrl } = await relayWith();
    const client = await registerClient(baseUrl);
    const first = await tokensFor(baseUrl, client);
    const second = await refreshed(baseUrl, client, first.refresh_token);
    const third = await refreshed(baseUrl, client, second.refresh_token);
    const otherSignIn = await tokensFor(baseUrl, client);
    await expectInvalidGrant(await refresh(baseUrl, client, first.refresh_token));
    await expectInvalidGrant(await refresh(baseUrl, client, third.refresh_token));
    expect((await mcpInitialize(baseUrl, third.access_token)).status).toBe(401);
    expect((await mcpInitialize(baseUrl, otherSignIn.access_token)).status).toBe(200);
    await refreshed(baseUrl, client, otherSignIn.refresh_token);
  });

  it('continues a sign-in after a restart and still catches reuse that spans it', async () => {
    const before = await relayWith();
    const client = await registerClient(before.baseUrl);
    const first = await tokensFor(before.baseUrl, client);
    const second = await refreshed(before.baseUrl, client, first.refresh_token);
    const after = await relayWith();
    const third = await refreshed(after.baseUrl, client, second.refresh_token);
    await expectInvalidGrant(await refresh(after.baseUrl, client, first.refresh_token));
    await expectInvalidGrant(await refresh(after.baseUrl, client, third.refresh_token));
  });
});

describe('invalid_grant for every unusable code or refresh token', () => {
  it('rejects invalid, tampered, mistyped, pre-rotation, foreign-audience, wrong-client, revoked and expired refresh tokens', async () => {
    let clock = Date.now();
    const { baseUrl } = await relayWith({ now: () => clock });
    const client = await registerClient(baseUrl);
    const intruder = await registerClient(baseUrl, { client_name: 'Other' });
    const tokens = await tokensFor(baseUrl, client);
    const signer = new BlobSigner(DEVICE_TOKEN, () => clock);
    const cid = clientFingerprint(client.client_id);
    const preRotation = signer.sign('refresh', { jti: 'old', cid, sc: 'browser' }, 3600);
    const otherServer = signer.sign('refresh', { jti: 'aud', cid, sc: 'browser', aud: 'https://other.example/mcp', fam: 'f1', gen: 1 }, 3600);
    for (const bad of ['garbage', tampered(tokens.refresh_token), tokens.access_token, preRotation, otherServer]) {
      await expectInvalidGrant(await refresh(baseUrl, client, bad));
    }
    await expectInvalidGrant(await refresh(baseUrl, intruder, tokens.refresh_token));
    // None of the failures above touched the sign-in.
    const next = await refreshed(baseUrl, client, tokens.refresh_token);
    await postForm(`${baseUrl}/revoke`, { client_id: client.client_id, token: next.refresh_token });
    await expectInvalidGrant(await refresh(baseUrl, client, next.refresh_token));

    const later = await tokensFor(baseUrl, client);
    clock += 31 * 24 * 3600_000;
    await expectInvalidGrant(await refresh(baseUrl, client, later.refresh_token));
  });

  it('rejects invalid, tampered and expired authorization codes', async () => {
    let clock = Date.now();
    const { baseUrl } = await relayWith({ now: () => clock });
    const client = await registerClient(baseUrl);
    const { code, verifier } = await codeFor(baseUrl, client);
    await expectInvalidGrant(await exchange(baseUrl, client, 'garbage', verifier));
    await expectInvalidGrant(await exchange(baseUrl, client, tampered(code), verifier));
    clock += 6 * 60_000;
    await expectInvalidGrant(await exchange(baseUrl, client, code, verifier));
  });

  it('rejects codes and refresh tokens issued for another server with the same device token', async () => {
    const home = await relayWith();
    const away = await relayWith({ config: testConfig({ publicUrl: 'https://other.example', resourceUrl: 'https://other.example/mcp' }) });
    const client = await registerClient(home.baseUrl);
    const { code, verifier } = await codeFor(home.baseUrl, client);
    await expectInvalidGrant(await exchange(away.baseUrl, client, code, verifier));
    const tokens = await tokensFor(home.baseUrl, client);
    await expectInvalidGrant(await refresh(away.baseUrl, client, tokens.refresh_token));
    expect((await mcpInitialize(away.baseUrl, tokens.access_token)).status).toBe(401);
  });
});

describe("Claude's connector requirements", () => {
  it('advertises S256 PKCE, registration and public clients in the authorization server metadata', async () => {
    const { baseUrl } = await relayWith();
    const metadata = (await (await fetch(`${baseUrl}/.well-known/oauth-authorization-server`)).json()) as Record<string, unknown>;
    expect(metadata.code_challenge_methods_supported).toEqual(['S256']);
    expect(metadata.registration_endpoint).toBe(`${PUBLIC_URL}/register`);
    expect(metadata.token_endpoint_auth_methods_supported).toContain('none');
    expect(metadata.grant_types_supported).toEqual(expect.arrayContaining(['authorization_code', 'refresh_token']));
  });

  it('names exactly PUBLIC_URL/mcp as the resource and answers 401 with a pointer to its metadata', async () => {
    const publicUrl = 'https://relay.example.com';
    const { baseUrl } = await relayWith({ config: testConfig({ publicUrl, resourceUrl: `${publicUrl}/mcp` }) });
    const metadata = (await (await fetch(`${baseUrl}/.well-known/oauth-protected-resource/mcp`)).json()) as Record<string, unknown>;
    expect(metadata.resource).toBe('https://relay.example.com/mcp');
    expect(metadata.authorization_servers).toEqual(['https://relay.example.com/']);
    const attempts: ReadonlyArray<Record<string, string>> = [{}, { Authorization: 'Bearer not-a-token' }];
    for (const auth of attempts) {
      const res = await fetch(`${baseUrl}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth }, body: '{}' });
      expect(res.status).toBe(401);
      const challenge = res.headers.get('www-authenticate') ?? '';
      expect(challenge).toMatch(/^Bearer /);
      expect(challenge).toContain('resource_metadata="https://relay.example.com/.well-known/oauth-protected-resource/mcp"');
      expect(challenge).toContain('scope="browser"');
    }
  });

  it('allows the claude.ai and claude.com callbacks with the default configuration', async () => {
    const { config } = loadConfig({ LEDON_DEVICE_TOKEN: DEVICE_TOKEN, LEDON_PASSWORD: PASSWORD });
    const { baseUrl } = await relayWith({ config });
    for (const callback of ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback']) {
      const client = await registerClient(baseUrl, { redirect_uris: [callback] });
      const location = await approve(baseUrl, client, { challenge: pkcePair().challenge });
      expect(location.origin + location.pathname).toBe(callback);
    }
  });

  it('matches loopback callbacks on any port for localhost and 127.0.0.1, also when registered without a port', async () => {
    const { baseUrl } = await relayWith();
    const cases = [
      ['http://localhost:6274/oauth/callback', 'http://localhost:51234/oauth/callback'],
      ['http://127.0.0.1:33418/callback', 'http://127.0.0.1:40000/callback'],
      ['http://localhost/callback', 'http://localhost:3118/callback'],
      ['http://127.0.0.1/callback', 'http://127.0.0.1:3118/callback'],
    ];
    for (const [registered = '', used = ''] of cases) {
      const client = await registerClient(baseUrl, { redirect_uris: [registered] });
      const { verifier, challenge } = pkcePair();
      const location = await approve(baseUrl, client, { challenge, redirectUri: used });
      expect(location.origin + location.pathname).toBe(used);
      const res = await exchange(baseUrl, client, location.searchParams.get('code') ?? '', verifier, { redirect_uri: used });
      expect(res.status).toBe(200);
    }
    const client = await registerClient(baseUrl, { redirect_uris: ['http://localhost:6274/cb'] });
    const otherHost = await fetch(authorizeUrl(baseUrl, client, { challenge: pkcePair().challenge, redirectUri: 'http://127.0.0.1:6274/cb' }), {
      redirect: 'manual',
    });
    expect(otherHost.status).toBe(400);
  });

  it('answers a form-encoded token request with JSON and no-store', async () => {
    const { baseUrl } = await relayWith();
    const client = await registerClient(baseUrl);
    const { code, verifier } = await codeFor(baseUrl, client);
    const res = await exchange(baseUrl, client, code, verifier);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('Consent page safeguards', () => {
  it('shows the callback host prominently and warns when it is a loopback address', async () => {
    const { baseUrl } = await relayWith();
    const claude = await registerClient(baseUrl);
    const page = await (await fetch(authorizeUrl(baseUrl, claude, { challenge: pkcePair().challenge }))).text();
    expect(page).toContain('<span class="host">claude.ai</span>');
    expect(page).toContain('calls itself “Claude”');
    expect(page).not.toContain('class="warning"');

    const local = await registerClient(baseUrl, { redirect_uris: ['http://localhost:6274/oauth/callback'] });
    const localPage = await (await fetch(authorizeUrl(baseUrl, local, { challenge: pkcePair().challenge }))).text();
    expect(localPage).toContain('<span class="host">localhost:6274</span>');
    expect(localPage).toMatch(/<p class="warning" role="alert"><strong>This access goes to a program on the device you are using/);
    expect(localPage).toContain('any program running on this device can listen there');
  });

  it('answers each consent request only once', async () => {
    const { baseUrl } = await relayWith();
    const client = await registerClient(baseUrl);
    const request = await consentRequest(baseUrl, client, { challenge: pkcePair().challenge });
    expect((await decide(baseUrl, { request, password: PASSWORD, decision: 'approve' })).status).toBe(302);
    for (const decision of ['approve', 'deny']) {
      const again = await decide(baseUrl, { request, password: PASSWORD, decision });
      expect(again.status).toBe(400);
      expect(await again.text()).toContain('already answered');
    }
  });

  it('refuses client metadata too large to become a client id with invalid_client_metadata', async () => {
    const { baseUrl } = await relayWith();
    const redirect_uris = Array.from({ length: 10 }, (_, i) => `http://localhost:${6000 + i}/${'x'.repeat(2000)}`);
    const res = await register(baseUrl, { redirect_uris, token_endpoint_auth_method: 'none' });
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe('invalid_client_metadata');
  });

  it('never logs tokens, codes, consent requests or passwords', async () => {
    const logger = captureLogger();
    let clock = Date.now();
    const { baseUrl } = await relayWith({ logger, now: () => clock });
    const client = await registerClient(baseUrl);
    const { verifier, challenge } = pkcePair();
    const request = await consentRequest(baseUrl, client, { challenge, state: 'STATE-SECRET' });
    await decide(baseUrl, { request, password: 'WRONG-PASSWORD-SECRET', decision: 'approve' });
    const res = await decide(baseUrl, { request, password: PASSWORD, decision: 'approve' });
    const code = new URL(res.headers.get('location') ?? '').searchParams.get('code') ?? '';
    const tokens = (await (await exchange(baseUrl, client, code, verifier)).json()) as Tokens;
    const next = await refreshed(baseUrl, client, tokens.refresh_token);
    clock += 61_000;
    await expectInvalidGrant(await refresh(baseUrl, client, tokens.refresh_token));
    await postForm(`${baseUrl}/revoke`, { client_id: client.client_id, token: next.refresh_token });
    const log = logger.lines.join('\n');
    expect(log).toContain('oauth_password_wrong');
    expect(log).toContain('oauth_refresh_reuse_detected');
    expect(log).toContain('oauth_revoked');
    for (const secret of [DEVICE_TOKEN, PASSWORD, 'WRONG-PASSWORD-SECRET', 'STATE-SECRET', request, code, verifier, client.client_id]) {
      expect(log).not.toContain(secret);
    }
    for (const token of [tokens.access_token, tokens.refresh_token, next.access_token, next.refresh_token]) {
      expect(log).not.toContain(token);
    }
  });
});
