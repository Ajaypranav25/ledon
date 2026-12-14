/**
 * Smoke test for a running relay: mints a short-lived token, connects with
 * the MCP SDK client and drives a few tools. Pair it with `npm run fake-phone`
 * (or a real phone in Agent mode).
 *
 *   LEDON_DEVICE_TOKEN=... [LEDON_SIGNING_KEY=...] PUBLIC_URL=http://localhost:8787 npm run smoke
 *   (LEDON_MCP_URL overrides the endpoint, default PUBLIC_URL/mcp)
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { ConfigError, loadConfig } from '../src/config.js';
import { OAUTH_SCOPE } from '../src/oauth/clients.js';
import { oauthSigningSecret } from '../src/oauth/index.js';
import { signAccessToken } from '../src/oauth/provider.js';
import { BlobSigner } from '../src/oauth/signing.js';

const STEPS: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
  ['phone_status', {}],
  ['navigate', { url: 'example.com' }],
  ['read_page', { mode: 'interactive' }],
  ['click', { ref: 'e1' }],
  ['go_back', {}],
  ['type_text', { ref: 'e2', text: 'ledon smoke test', submit: true }],
  ['screenshot', {}],
  ['list_tabs', {}],
  ['click', { ref: 'e1', x: 10, y: 10 }],
];

function summary(result: CallToolResult): string {
  const parts = result.content.map((item) => {
    if (item.type === 'text') return item.text.split('\n')[0] ?? '';
    if (item.type === 'image') return `[${item.mimeType} image, ${Math.round((item.data.length * 3) / 4 / 1024)} KiB]`;
    return `[${item.type}]`;
  });
  return `${result.isError ? 'ERROR ' : ''}${parts.join(' | ')}`;
}

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig(process.env).config;
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
  const endpoint = new URL(process.env.LEDON_MCP_URL ?? config.resourceUrl);
  const token = signAccessToken(new BlobSigner(oauthSigningSecret(config)), 'ledon-smoke', OAUTH_SCOPE, config, 300);
  const client = new Client({ name: 'ledon-smoke', version: '0.1.0' });
  await client.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  const { tools } = await client.listTools();
  process.stdout.write(`connected to ${endpoint.href}: server ${client.getServerVersion()?.name} with ${tools.length} tools\n`);
  let failures = 0;
  for (const [name, args] of STEPS) {
    const started = Date.now();
    const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
    const expectError = name === 'click' && 'x' in args;
    if (Boolean(result.isError) !== expectError) failures += 1;
    process.stdout.write(`${name.padEnd(13)} ${String(Date.now() - started).padStart(5)} ms  ${summary(result)}\n`);
  }
  await client.close();
  process.stdout.write(failures === 0 ? 'smoke test passed\n' : `smoke test: ${failures} unexpected result(s)\n`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((error: unknown) => {
  process.stderr.write(`smoke test failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
