/**
 * A fake phone: connects to a relay the way the Ledon app does and answers
 * every tool with canned text (plus a generated PNG for screenshot), so you
 * can try Claude or MCP Inspector against the relay without an Android device.
 *
 *   LEDON_RELAY_URL=http://localhost:8787 LEDON_DEVICE_TOKEN=... npm run fake-phone
 */
import { WebSocket, type RawData } from 'ws';
import type { PhoneResult } from '../src/device/protocol.js';
import { FakeBrowser } from './fake-browser.js';

const PING_INTERVAL_MS = 25_000;
const FIRST_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;
const MAX_PAYLOAD = 16 * 1024 * 1024;
const DEVICE = { name: 'Fake phone', manufacturer: 'Ledon', model: 'fake-phone', android: '15', sdk: 35, app: '0.1.0' };

interface Call {
  readonly id: string;
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
}

function log(message: string): void {
  process.stdout.write(`[fake-phone] ${new Date().toISOString()} ${message}\n`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** https://relay.example.com[/mcp] → wss://relay.example.com/device */
export function deviceUrl(relayUrl: string): string {
  const url = new URL(relayUrl.trim());
  if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol === 'http:') url.protocol = 'ws:';
  else if (url.protocol !== 'wss:' && url.protocol !== 'ws:') throw new Error(`unsupported scheme ${url.protocol}`);
  url.pathname = `${url.pathname.replace(/\/+$/, '').replace(/\/(mcp|device)$/, '')}/device`;
  url.search = '';
  url.hash = '';
  return url.href;
}

class FakePhone {
  private readonly browser = new FakeBrowser();
  private readonly running = new Map<string, AbortController>();
  private queue: Promise<void> = Promise.resolve();
  private backoffMs = FIRST_BACKOFF_MS;
  private stopped = false;

  constructor(
    private readonly url: string,
    private readonly token: string,
  ) {}

  connect(): void {
    const ws = new WebSocket(this.url, { headers: { Authorization: `Bearer ${this.token}` }, maxPayload: MAX_PAYLOAD });
    let alive = true;
    let pinger: NodeJS.Timeout | undefined;

    ws.on('unexpected-response', (_req, res) => {
      const hint = res.statusCode === 401 ? ' — is LEDON_DEVICE_TOKEN the same as on the relay?' : '';
      log(`relay refused the connection: HTTP ${res.statusCode}${hint}`);
      if (res.statusCode === 401) {
        this.stopped = true;
        process.exitCode = 1;
      }
      res.resume();
      ws.terminate();
    });
    ws.on('open', () => {
      log(`connected to ${this.url}`);
      this.backoffMs = FIRST_BACKOFF_MS;
      pinger = setInterval(() => {
        if (!alive) {
          log('no pong from the relay; reconnecting');
          ws.terminate();
          return;
        }
        alive = false;
        ws.ping();
      }, PING_INTERVAL_MS);
    });
    ws.on('pong', () => {
      alive = true;
    });
    ws.on('message', (data) => this.onMessage(ws, data));
    ws.on('error', (error: NodeJS.ErrnoException) => log(`socket error: ${error.message || error.code || error.name}`));
    ws.on('close', (code, reason) => {
      clearInterval(pinger);
      for (const controller of this.running.values()) controller.abort();
      if (code === 4001) {
        log('another phone took over this relay (4001); exiting');
        this.stopped = true;
      } else if (code === 4002) {
        log('the relay does not speak protocol 1 (4002); exiting');
        this.stopped = true;
        process.exitCode = 1;
      }
      if (this.stopped) return;
      log(`disconnected (${code}${reason.length > 0 ? ` ${reason.toString()}` : ''}); reconnecting in ${this.backoffMs / 1000} s`);
      setTimeout(() => this.connect(), this.backoffMs);
      this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS);
    });
  }

  private onMessage(ws: WebSocket, data: RawData): void {
    let frame: unknown;
    try {
      frame = JSON.parse(String(data));
    } catch {
      log('ignored a malformed frame');
      return;
    }
    if (!isRecord(frame)) return;
    if (frame.type === 'welcome') {
      log(`relay ${String(frame.server)} says welcome; sending hello`);
      ws.send(JSON.stringify({ type: 'hello', protocol: 1, device: DEVICE }));
    } else if (frame.type === 'cancel' && typeof frame.id === 'string') {
      this.running.get(frame.id)?.abort();
    } else if (frame.type === 'call' && typeof frame.id === 'string' && typeof frame.tool === 'string') {
      const call: Call = { id: frame.id, tool: frame.tool, args: isRecord(frame.args) ? frame.args : {} };
      const controller = new AbortController();
      this.running.set(call.id, controller);
      // PROTOCOL.md: the phone runs calls one at a time, in arrival order.
      this.queue = this.queue.then(() => this.run(ws, call, controller));
    }
  }

  private async run(ws: WebSocket, call: Call, controller: AbortController): Promise<void> {
    const started = Date.now();
    try {
      if (controller.signal.aborted) return;
      const result = await this.browser.handle(call.tool, call.args, controller.signal);
      this.reply(ws, call, controller, result, started);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.reply(ws, call, controller, { ok: false, error: { code: 'internal', message } }, started);
    } finally {
      this.running.delete(call.id);
    }
  }

  private reply(ws: WebSocket, call: Call, controller: AbortController, result: PhoneResult, started: number): void {
    if (controller.signal.aborted) {
      log(`${call.id} ${call.tool} cancelled`);
      return;
    }
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'result', id: call.id, ...result }));
    log(`${call.id} ${call.tool} → ${result.ok ? 'ok' : result.error.code} (${Date.now() - started} ms)`);
  }
}

function main(): void {
  const relayUrl = process.env.LEDON_RELAY_URL ?? 'http://localhost:8787';
  const token = process.env.LEDON_DEVICE_TOKEN;
  if (token === undefined || token.trim() === '') {
    process.stderr.write('Set LEDON_DEVICE_TOKEN to the relay\'s device token (and LEDON_RELAY_URL, default http://localhost:8787).\n');
    process.exit(1);
  }
  let url: string;
  try {
    url = deviceUrl(relayUrl);
  } catch {
    process.stderr.write(`LEDON_RELAY_URL is not a valid http(s) URL: ${relayUrl}\n`);
    process.exit(1);
  }
  new FakePhone(url, token.trim()).connect();
  process.on('SIGINT', () => {
    log('bye');
    process.exit(0);
  });
}

main();
