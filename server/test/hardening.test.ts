import { afterEach, describe, expect, it } from 'vitest';
import { signAccessToken } from '../src/oauth/provider.js';
import { BlobSigner } from '../src/oauth/signing.js';
import { DEVICE_TOKEN, startRelay, testConfig, type RunningRelay } from './helpers.js';

const INITIALIZE = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'hardening-test', version: '1' } },
});

function postInitialize(baseUrl: string, token: string): Promise<Response> {
  return fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: INITIALIZE,
  });
}

let running: RunningRelay | undefined;

afterEach(async () => {
  await running?.close();
  running = undefined;
});

describe('Strict-Transport-Security', () => {
  it('is sent when the public URL is https', async () => {
    const publicUrl = 'https://relay.example.com';
    running = await startRelay({ config: testConfig({ publicUrl, resourceUrl: `${publicUrl}/mcp` }) });
    const response = await fetch(`${running.baseUrl}/healthz`);
    expect(response.headers.get('strict-transport-security')).toBe('max-age=31536000');
  });

  it('is not sent for a plain-http local relay', async () => {
    running = await startRelay();
    const response = await fetch(`${running.baseUrl}/healthz`);
    expect(response.headers.get('strict-transport-security')).toBeNull();
  });
});

describe('LEDON_SIGNING_KEY', () => {
  it('signs OAuth tokens with the separate key, so the device token cannot mint access tokens', async () => {
    const config = testConfig({ signingKey: 's'.repeat(40) });
    running = await startRelay({ config });

    const fromDeviceToken = signAccessToken(new BlobSigner(DEVICE_TOKEN), 'attacker', 'browser', config);
    expect((await postInitialize(running.baseUrl, fromDeviceToken)).status).toBe(401);

    const fromSigningKey = signAccessToken(new BlobSigner('s'.repeat(40)), 'real-client', 'browser', config);
    expect((await postInitialize(running.baseUrl, fromSigningKey)).status).toBe(200);
  });

  it('falls back to the device token when no signing key is set', async () => {
    const config = testConfig();
    running = await startRelay({ config });
    const token = signAccessToken(new BlobSigner(DEVICE_TOKEN), 'client', 'browser', config);
    expect((await postInitialize(running.baseUrl, token)).status).toBe(200);
  });
});
