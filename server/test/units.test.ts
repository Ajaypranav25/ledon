import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { describeDevice, parsePhoneFrame } from '../src/device/protocol.js';
import { clientAddress } from '../src/http/client-address.js';
import { escapeHtml } from '../src/http/html.js';
import { formatLine } from '../src/log.js';
import { formatAgo, offlineStatusText, toCallToolResult } from '../src/mcp/results.js';
import { normalizeRef } from '../src/mcp/tools.js';
import { FailureLimiter, UsedCodes } from '../src/oauth/limits.js';
import { sameResource } from '../src/oauth/provider.js';
import { isRedirectAllowed } from '../src/oauth/redirects.js';
import { BlobSigner } from '../src/oauth/signing.js';

const TOKEN = 'unit-test-device-token-0123456789';

describe('BlobSigner', () => {
  it('round-trips claims and enforces type, signature, key and expiry', () => {
    let now = 1_000_000_000_000;
    const signer = new BlobSigner(TOKEN, () => now);
    const blob = signer.sign('code', { a: 1 }, 60);
    expect(signer.verify(blob, 'code')).toMatchObject({ typ: 'code', a: 1, iat: 1_000_000_000, exp: 1_000_000_060 });
    expect(signer.verify(blob, 'access')).toBeUndefined();
    expect(new BlobSigner('another-device-token-0123456789', () => now).verify(blob, 'code')).toBeUndefined();
    const [payload = '', tag = ''] = blob.split('.');
    const forged = Buffer.from(JSON.stringify({ typ: 'code', a: 2, iat: 1, exp: 9_999_999_999 })).toString('base64url');
    expect(signer.verify(`${forged}.${tag}`, 'code')).toBeUndefined();
    expect(signer.verify(`${payload}.${tag.slice(0, -1)}A`, 'code')).toBeUndefined();
    expect(signer.verify('garbage', 'code')).toBeUndefined();
    expect(signer.verify(42, 'code')).toBeUndefined();
    now += 60_000;
    expect(signer.verify(blob, 'code')).toBeUndefined();
  });

  it('keeps reserved claims from being overridden by data', () => {
    const signer = new BlobSigner(TOKEN);
    const blob = signer.sign('client', { typ: 'access', iat: 1, exp: 2 });
    expect(signer.verify(blob, 'client')).toMatchObject({ typ: 'client' });
    expect(signer.verify(blob, 'access')).toBeUndefined();
  });
});

describe('redirect policy', () => {
  const policy = { allowed: ['https://claude.ai/api/mcp/auth_callback'], allowLoopback: true };
  it('allows exact matches and loopback http on any port only', () => {
    expect(isRedirectAllowed('https://claude.ai/api/mcp/auth_callback', policy)).toBe(true);
    expect(isRedirectAllowed('https://claude.ai/api/mcp/auth_callback?x=1', policy)).toBe(false);
    expect(isRedirectAllowed('http://localhost:6274/oauth/callback', policy)).toBe(true);
    expect(isRedirectAllowed('http://127.0.0.1:1/cb', policy)).toBe(true);
    expect(isRedirectAllowed('https://localhost:6274/cb', policy)).toBe(false);
    expect(isRedirectAllowed('http://localhost.evil.example/cb', policy)).toBe(false);
    expect(isRedirectAllowed('http://user@localhost:1/cb', policy)).toBe(false);
    expect(isRedirectAllowed('http://localhost:6274/cb', { ...policy, allowLoopback: false })).toBe(false);
  });
});

describe('limits', () => {
  it('blocks a key after its limit and forgets failures after the window', () => {
    let now = 0;
    const limiter = new FailureLimiter({ perKeyLimit: 2, perKeyWindowMs: 1000, globalLimit: 10, globalWindowMs: 5000, now: () => now });
    limiter.recordFailure('a');
    expect(limiter.isBlocked('a')).toBe(false);
    limiter.recordFailure('a');
    expect(limiter.isBlocked('a')).toBe(true);
    expect(limiter.isBlocked('b')).toBe(false);
    now = 1000;
    expect(limiter.isBlocked('a')).toBe(false);
  });

  it('blocks everyone after the global limit', () => {
    const limiter = new FailureLimiter({ perKeyLimit: 5, perKeyWindowMs: 1000, globalLimit: 3, globalWindowMs: 5000 });
    for (const key of ['a', 'b', 'c']) limiter.recordFailure(key);
    expect(limiter.isBlocked('fresh')).toBe(true);
  });

  it('limits per key only when no global limit is set', () => {
    const limiter = new FailureLimiter({ perKeyLimit: 2, perKeyWindowMs: 1000 });
    for (let i = 0; i < 50; i += 1) limiter.recordFailure(`key-${i}`);
    expect(limiter.isBlocked('fresh')).toBe(false);
    limiter.recordFailure('key-0');
    expect(limiter.isBlocked('key-0')).toBe(true);
  });

  it('remembers used codes until they expire', () => {
    let now = 100;
    const used = new UsedCodes(() => now);
    expect(used.consume('x', 160)).toBe(true);
    expect(used.consume('x', 160)).toBe(false);
    now = 161;
    expect(used.consume('y', 200)).toBe(true);
  });
});

describe('client address of a raw request', () => {
  const request = (remoteAddress: string, forwardedFor?: string) =>
    ({ socket: { remoteAddress }, headers: forwardedFor === undefined ? {} : { 'x-forwarded-for': forwardedFor } }) as unknown as IncomingMessage;

  it('walks X-Forwarded-For back only through trusted hops, like req.ip', () => {
    const chain = request('10.0.0.1', '203.0.113.7, 198.51.100.9');
    expect(clientAddress(chain, () => false)).toBe('10.0.0.1');
    expect(clientAddress(chain, (_address, hop) => hop < 1)).toBe('198.51.100.9');
    expect(clientAddress(chain, () => true)).toBe('203.0.113.7');
    expect(clientAddress(request('10.0.0.1'), () => true)).toBe('10.0.0.1');
  });
});

describe('phone frames', () => {
  it('parses hello and sanitizes device fields', () => {
    const frame = parsePhoneFrame(JSON.stringify({ type: 'hello', protocol: 1, device: { name: 'Evil\nname', sdk: 35, model: 7, extra: true } }));
    expect(frame).toEqual({ type: 'hello', protocol: 1, device: { name: 'Evil name', sdk: 35 } });
  });

  it('returns null for malformed frames and ignored for unknown ones', () => {
    expect(parsePhoneFrame('{nope')).toBeNull();
    expect(parsePhoneFrame('"text"')).toBeNull();
    expect(parsePhoneFrame('{"type":"party"}')).toEqual({ type: 'ignored' });
    expect(parsePhoneFrame('{"type":"result","ok":true}')).toEqual({ type: 'ignored' });
  });

  it('describes devices compactly', () => {
    expect(describeDevice({ name: 'Pixel 8', manufacturer: 'Google', model: 'GKWS6', android: '15', sdk: 35, app: '0.1.0' })).toBe(
      'Pixel 8 (Google GKWS6 · Android 15 / SDK 35 · Ledon 0.1.0)',
    );
    expect(describeDevice(undefined)).toBe('unknown device');
  });
});

describe('result helpers', () => {
  it('maps results to MCP content', () => {
    expect(toCallToolResult({ ok: true, text: 'hi' })).toEqual({ content: [{ type: 'text', text: 'hi' }] });
    expect(toCallToolResult({ ok: false, error: { code: 'timeout', message: 'slow' } })).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'Error (timeout): slow' }],
    });
  });

  it('formats offline status and ages', () => {
    expect(formatAgo(2_000)).toBe('just now');
    expect(formatAgo(90_000)).toBe('2 min ago');
    expect(offlineStatusText({ online: false }, 0)).toContain('No phone has connected');
  });

  it('normalizes refs and resource identifiers', () => {
    expect(normalizeRef(' [e12] ')).toBe('e12');
    expect(sameResource('https://a.example/mcp/', 'https://a.example/mcp')).toBe(true);
    expect(sameResource('https://A.example/mcp#x', 'https://a.example/mcp')).toBe(true);
    expect(sameResource('https://a.example/', 'https://a.example/mcp')).toBe(false);
  });

  it('escapes HTML and keeps log lines on one line', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
    const line = formatLine('info', 'phone_connected', { device: 'Fake\nphone', ms: 3 }, new Date(0));
    expect(line).toBe('1970-01-01T00:00:00.000Z INFO phone_connected device="Fake\\nphone" ms=3');
  });
});
