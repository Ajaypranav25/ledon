/**
 * Interop check: the MCP SDK's own OAuth client (discovery from the 401,
 * dynamic registration, PKCE, consent, token exchange) against the relay.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { afterEach, describe, expect, it } from 'vitest';
import { PASSWORD, startRelay, testConfig, type RunningRelay } from './helpers.js';

const REDIRECT = 'http://localhost:33418/callback';

/** Plays both the MCP client's storage and the user's browser on the consent page. */
class BrowserlessOAuthClient implements OAuthClientProvider {
  info: OAuthClientInformationMixed | undefined;
  saved: OAuthTokens | undefined;
  verifier = '';
  code: string | undefined;
  authorizationUrl: URL | undefined;

  get redirectUrl(): string {
    return REDIRECT;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: 'SDK interop test',
      redirect_uris: [REDIRECT],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }

  state(): string {
    return 'interop-state';
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    return this.info;
  }

  saveClientInformation(info: OAuthClientInformationMixed): void {
    this.info = info;
  }

  tokens(): OAuthTokens | undefined {
    return this.saved;
  }

  saveTokens(tokens: OAuthTokens): void {
    this.saved = tokens;
  }

  saveCodeVerifier(verifier: string): void {
    this.verifier = verifier;
  }

  codeVerifier(): string {
    return this.verifier;
  }

  async redirectToAuthorization(url: URL): Promise<void> {
    this.authorizationUrl = url;
    const page = await fetch(url, { redirect: 'manual' });
    const request = /name="request" value="([^"]+)"/.exec(await page.text())?.[1];
    if (request === undefined) throw new Error(`no consent form (HTTP ${page.status})`);
    const decision = await fetch(new URL('/authorize/decide', url), {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ request, password: PASSWORD, decision: 'approve' }),
    });
    const location = new URL(decision.headers.get('location') ?? '');
    if (location.searchParams.get('state') !== 'interop-state') throw new Error('state was not echoed');
    this.code = location.searchParams.get('code') ?? undefined;
  }
}

async function freePort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

let running: RunningRelay | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

describe('MCP SDK OAuth client against the relay', () => {
  it('discovers, registers, gets consent, exchanges the code and calls tools', async () => {
    // The client follows the URLs in the metadata, so PUBLIC_URL must name the real port.
    const port = await freePort();
    const publicUrl = `http://127.0.0.1:${port}`;
    running = await startRelay({ config: testConfig({ port, publicUrl, resourceUrl: `${publicUrl}/mcp` }), hub: { reconnectWaitMs: 100 } }, port);

    const oauth = new BrowserlessOAuthClient();
    const endpoint = new URL(`${publicUrl}/mcp`);
    const first = new Client({ name: 'interop', version: '1.0.0' });
    const firstTransport = new StreamableHTTPClientTransport(endpoint, { authProvider: oauth });
    await expect(first.connect(firstTransport)).rejects.toBeInstanceOf(UnauthorizedError);
    expect(oauth.info?.client_id).toBeTypeOf('string');
    expect(oauth.authorizationUrl?.searchParams.get('resource')).toBe(`${publicUrl}/mcp`);
    expect(oauth.code).toBeTypeOf('string');

    await firstTransport.finishAuth(oauth.code ?? '');
    expect(oauth.saved?.access_token).toBeTypeOf('string');
    expect(oauth.saved?.refresh_token).toBeTypeOf('string');

    const client = new Client({ name: 'interop', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(endpoint, { authProvider: oauth }));
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(18);
    const status = await client.callTool({ name: 'phone_status', arguments: {} });
    expect(JSON.stringify(status.content)).toContain('offline');
    await client.close();
  });
});
