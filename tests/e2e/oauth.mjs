// Connects an MCP client to a relay the way Claude's custom connector does:
// discovery → dynamic client registration → PKCE authorize → consent form → token.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';

const REDIRECT = 'http://localhost:53682/callback';

class MemoryProvider {
  constructor() { this.info = undefined; this.tok = undefined; this.verifier = ''; this.authUrl = null; }
  get redirectUrl() { return REDIRECT; }
  get clientMetadata() {
    return {
      client_name: 'Ledon e2e',
      redirect_uris: [REDIRECT],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }
  clientInformation() { return this.info; }
  saveClientInformation(info) { this.info = info; }
  tokens() { return this.tok; }
  saveTokens(t) { this.tok = t; }
  redirectToAuthorization(url) { this.authUrl = url; }
  saveCodeVerifier(v) { this.verifier = v; }
  codeVerifier() { return this.verifier; }
}

function attrs(tag) {
  const out = {};
  for (const m of tag.matchAll(/([a-zA-Z_:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
    out[m[1].toLowerCase()] = (m[3] ?? m[4] ?? '').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }
  return out;
}

// Fetches the consent page, fills the password, presses the approve button, and
// returns the authorization code from the redirect. Generic: reads the form.
export async function approveConsent(authUrl, password, { approve = true } = {}) {
  const page = await fetch(authUrl, { redirect: 'manual' });
  const html = await page.text();
  if (page.status !== 200) throw new Error(`consent page HTTP ${page.status}: ${html.slice(0, 300)}`);
  const csp = page.headers.get('content-security-policy') || '';
  const form = /<form\b[^>]*>/i.exec(html);
  if (!form) throw new Error('no form on consent page');
  const fa = attrs(form[0]);
  const action = new URL(fa.action || authUrl.toString(), authUrl);
  const body = new URLSearchParams();
  let passwordField = null;
  for (const m of html.matchAll(/<input\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    if (!a.name) continue;
    if ((a.type || '').toLowerCase() === 'password') passwordField = a.name;
    else if ((a.type || '').toLowerCase() === 'hidden') body.set(a.name, a.value ?? '');
  }
  if (!passwordField) throw new Error('no password field on consent page');
  body.set(passwordField, password);
  const buttons = [...html.matchAll(/<button\b[^>]*>/gi)].map(m => attrs(m[0])).filter(a => a.name);
  const want = approve ? /approve|allow|yes|accept/i : /deny|cancel|no|reject/i;
  const btn = buttons.find(b => want.test(b.value || '')) || buttons[0];
  if (btn) body.set(btn.name, btn.value ?? '');
  const res = await fetch(action, {
    method: (fa.method || 'post').toUpperCase(),
    body,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    redirect: 'manual',
  });
  const location = res.headers.get('location');
  if (res.status < 300 || res.status >= 400 || !location) {
    const text = await res.text();
    throw new Error(`consent submit HTTP ${res.status}: ${text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 300)}`);
  }
  const back = new URL(location);
  if (back.searchParams.get('error')) return { error: back.searchParams.get('error'), csp, location };
  return { code: back.searchParams.get('code'), state: back.searchParams.get('state'), csp, location };
}

export async function connect(relayUrl, password) {
  const mcpUrl = new URL('/mcp', relayUrl);
  const provider = new MemoryProvider();
  const first = new StreamableHTTPClientTransport(mcpUrl, { authProvider: provider });
  const probe = new Client({ name: 'ledon-e2e', version: '0.1.0' });
  try {
    await probe.connect(first);
    return { client: probe, provider };
  } catch (e) {
    if (!(e instanceof UnauthorizedError)) throw e;
  }
  if (!provider.authUrl) throw new Error('relay did not start an OAuth flow');
  const consent = await approveConsent(provider.authUrl, password);
  if (!consent.code) throw new Error(`consent did not return a code: ${consent.location}`);
  await first.finishAuth(consent.code);
  const transport = new StreamableHTTPClientTransport(mcpUrl, { authProvider: provider });
  const client = new Client({ name: 'ledon-e2e', version: '0.1.0' });
  await client.connect(transport);
  return { client, provider, consent };
}
