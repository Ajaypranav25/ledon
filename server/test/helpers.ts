import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { createRelay, type Relay, type RelayOptions } from '../src/app.js';
import type { Config } from '../src/config.js';
import { DeviceHub, type DeviceHubOptions } from '../src/device/hub.js';
import { createLogger, type Logger } from '../src/log.js';

export const DEVICE_TOKEN = 'test-device-token-0123456789abcdef';
export const PASSWORD = 'correct horse battery';
export const PUBLIC_URL = 'http://localhost:8787';
export const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

export type Frame = Record<string, unknown>;

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    port: 0,
    publicUrl: PUBLIC_URL,
    resourceUrl: `${PUBLIC_URL}/mcp`,
    deviceToken: DEVICE_TOKEN,
    password: PASSWORD,
    passwordIsDeviceToken: false,
    allowedRedirectUris: [CLAUDE_CALLBACK, 'https://claude.com/api/mcp/auth_callback'],
    allowLoopbackRedirects: true,
    accessTokenTtlSeconds: 3600,
    refreshTokenTtlSeconds: 30 * 24 * 3600,
    trustProxy: 1,
    ...overrides,
  };
}

export function captureLogger(): Logger & { readonly lines: string[] } {
  const lines: string[] = [];
  return { ...createLogger((line) => lines.push(line)), lines };
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function eventually(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition not met in time');
    await sleep(10);
  }
}

export interface RunningRelay {
  readonly relay: Relay;
  readonly baseUrl: string;
  readonly wsUrl: string;
  close(): Promise<void>;
}

export async function startRelay(options: Partial<RelayOptions> = {}, listenPort = 0): Promise<RunningRelay> {
  const relay = createRelay({ config: testConfig(), sdkRateLimits: false, ...options });
  const { port } = await relay.listen(listenPort, '127.0.0.1');
  return {
    relay,
    baseUrl: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}/device`,
    close: () => relay.close(),
  };
}

export interface RunningHub {
  readonly hub: DeviceHub;
  readonly url: string;
  close(): Promise<void>;
}

/** A DeviceHub on a bare node:http server (no Express, no MCP). */
export async function startHub(options: Partial<DeviceHubOptions> = {}): Promise<RunningHub> {
  const hub = new DeviceHub({ deviceToken: DEVICE_TOKEN, ...options });
  const server = http.createServer((_req, res) => {
    res.statusCode = 404;
    res.end();
  });
  server.on('upgrade', (req, socket, head) => hub.handleUpgrade(req, socket, head));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    hub,
    url: `ws://127.0.0.1:${port}/device`,
    close: async () => {
      await hub.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** Status code of a WebSocket upgrade attempt (101 when it was accepted). */
export function upgradeStatus(url: string, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers });
    ws.on('unexpected-response', (_req, res) => {
      resolve(res.statusCode ?? 0);
      res.resume();
      ws.terminate();
    });
    ws.on('open', () => {
      resolve(101);
      ws.close();
    });
    ws.on('error', () => undefined);
  });
}

export const TEST_DEVICE = { name: 'Test phone', manufacturer: 'Ledon', model: 'T1', android: '15', sdk: 35, app: '0.1.0' };

export interface PhoneOptions {
  readonly token?: string | null;
  readonly hello?: boolean;
  readonly protocol?: unknown;
  readonly device?: Readonly<Record<string, unknown>>;
  readonly autoPong?: boolean;
}

type CallHandler = (call: Frame) => Frame | undefined | Promise<Frame | undefined>;

/** A scriptable phone: records frames, can answer calls automatically. */
export class TestPhone {
  readonly frames: Frame[] = [];
  readonly closed: Promise<{ code: number; reason: string }>;
  private readonly taken = new Set<number>();
  private readonly waiters: Array<{ match: (frame: Frame) => boolean; take: (frame: Frame, index: number) => void }> = [];
  private handler: CallHandler | undefined;

  private constructor(readonly ws: WebSocket) {
    this.closed = new Promise((resolve) => ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() })));
    ws.on('message', (data) => this.onFrame(String(data)));
    ws.on('error', () => undefined);
  }

  static async connect(url: string, options: PhoneOptions = {}): Promise<TestPhone> {
    const headers: Record<string, string> = options.token === null ? {} : { Authorization: `Bearer ${options.token ?? DEVICE_TOKEN}` };
    const ws = new WebSocket(url, { headers, autoPong: options.autoPong ?? true });
    const phone = new TestPhone(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('unexpected-response', (_req, res) => reject(new Error(`upgrade refused: ${res.statusCode}`)));
    });
    if (options.hello !== false) {
      await phone.next('welcome');
      phone.send({ type: 'hello', protocol: options.protocol ?? 1, device: options.device ?? TEST_DEVICE });
    }
    return phone;
  }

  /** Answer every call with handler(call) (merged into a result frame with the call's id). */
  answer(handler: CallHandler): void {
    this.handler = handler;
  }

  send(frame: Frame | string): void {
    this.ws.send(typeof frame === 'string' ? frame : JSON.stringify(frame));
  }

  next(match: string | ((frame: Frame) => boolean), timeoutMs = 3000): Promise<Frame> {
    const predicate = typeof match === 'string' ? (frame: Frame) => frame.type === match : match;
    const index = this.frames.findIndex((frame, i) => !this.taken.has(i) && predicate(frame));
    if (index >= 0) {
      this.taken.add(index);
      return Promise.resolve(this.frames[index] as Frame);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for frame ${String(match)}`)), timeoutMs);
      this.waiters.push({
        match: predicate,
        take: (frame, i) => {
          clearTimeout(timer);
          this.taken.add(i);
          resolve(frame);
        },
      });
    });
  }

  calls(): Frame[] {
    return this.frames.filter((frame) => frame.type === 'call');
  }

  close(code = 1000): Promise<{ code: number; reason: string }> {
    this.ws.close(code);
    return this.closed;
  }

  private onFrame(raw: string): void {
    let frame: Frame;
    try {
      frame = JSON.parse(raw) as Frame;
    } catch {
      return;
    }
    const index = this.frames.push(frame) - 1;
    const waiter = this.waiters.find((candidate) => candidate.match(frame));
    if (waiter) {
      this.waiters.splice(this.waiters.indexOf(waiter), 1);
      waiter.take(frame, index);
    }
    const handler = this.handler;
    if (frame.type === 'call' && handler) {
      void Promise.resolve(handler(frame)).then((answer) => {
        if (answer) this.send({ type: 'result', id: frame.id, ...answer });
      });
    }
  }
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}
