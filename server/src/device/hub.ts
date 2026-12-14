/**
 * DeviceHub: holds the one phone connection (PROTOCOL.md section 1) and turns
 * tool calls into `call` frames and `result` frames back into results.
 * No MCP or Express knowledge lives here.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { STATUS_CODES, type IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { errorMessage, silentLogger, type Logger } from '../log.js';
import { FailureLimiter } from '../oauth/limits.js';
import {
  CloseCode,
  PROTOCOL_VERSION,
  RelayErrorCode,
  describeDevice,
  parsePhoneFrame,
  relayError,
  type DeviceInfo,
  type PhoneResult,
} from './protocol.js';

export interface PhoneSnapshot {
  readonly online: boolean;
  readonly device?: DeviceInfo;
  /** When the current connection completed its hello (online only). */
  readonly connectedAt?: number;
  /** Last time anything arrived from the phone (or it disconnected). */
  readonly lastSeen?: number;
}

/** What the MCP layer needs from the phone side. */
export interface PhoneGateway {
  call(tool: string, args: Readonly<Record<string, unknown>>, timeoutMs: number, signal?: AbortSignal): Promise<PhoneResult>;
  snapshot(): PhoneSnapshot;
}

export interface DeviceHubOptions {
  readonly deviceToken: string;
  readonly serverName?: string;
  readonly logger?: Logger;
  readonly pingIntervalMs?: number;
  readonly maxMissedPongs?: number;
  /** How long a call waits for a phone to (re)connect before failing with phone_offline. */
  readonly reconnectWaitMs?: number;
  /** Extra time on top of a call's timeoutMs before failing with relay_timeout. */
  readonly timeoutGraceMs?: number;
  /** A connection that sends no hello within this time is closed. */
  readonly helloTimeoutMs?: number;
  readonly maxPayloadBytes?: number;
  /** Client address of an upgrade request, for logs and the wrong-token limiter (default: the socket's peer). */
  readonly clientAddress?: (req: IncomingMessage) => string;
  /** Wrong device tokens accepted per client address within authFailureWindowMs before it is refused outright. */
  readonly authFailureLimit?: number;
  readonly authFailureWindowMs?: number;
  readonly now?: () => number;
}

export const HUB_DEFAULTS = {
  serverName: 'ledon-relay/0.1.0',
  pingIntervalMs: 30_000,
  maxMissedPongs: 2,
  reconnectWaitMs: 10_000,
  timeoutGraceMs: 2_000,
  helloTimeoutMs: 10_000,
  maxPayloadBytes: 16 * 1024 * 1024,
  // The app retries a 401 every 5 minutes, so a misconfigured phone stays far below this.
  authFailureLimit: 20,
  authFailureWindowMs: 15 * 60_000,
} as const;

const SHUTDOWN_GRACE_MS = 1_000;
/** Bounds the limiter's work per upgrade; more distinct addresses only evict the oldest. */
const AUTH_LIMITER_MAX_ADDRESSES = 1_000;

interface Connection {
  readonly ws: WebSocket;
  ready: boolean;
  device?: DeviceInfo;
  readyAt?: number;
  missedPongs: number;
  helloTimer?: NodeJS.Timeout;
}

interface PendingCall {
  readonly conn: Connection;
  readonly tool: string;
  settle(result: PhoneResult): void;
}

type Waiter = (conn: Connection | undefined) => void;

function seconds(ms: number): string {
  return `${Math.round(ms / 100) / 10} s`;
}

function rawDataToString(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

/** For logs: a scalar as text, anything else (objects can even throw in String()) as its type. */
function describeValue(value: unknown): string {
  return typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean' ? String(value).slice(0, 20) : typeof value;
}

function socketAddress(req: IncomingMessage): string {
  return req.socket.remoteAddress ?? 'unknown';
}

/** Answers a raw upgrade request with a plain HTTP error and closes the socket. */
export function rejectUpgrade(socket: Duplex, status: number): void {
  const reason = STATUS_CODES[status] ?? 'Error';
  const body = `${reason}\n`;
  const head = [
    `HTTP/1.1 ${status} ${reason}`,
    'Connection: close',
    'Content-Type: text/plain; charset=utf-8',
    `Content-Length: ${Buffer.byteLength(body)}`,
    ...(status === 401 ? ['WWW-Authenticate: Bearer'] : []),
  ];
  socket.once('finish', () => socket.destroy());
  socket.end(`${head.join('\r\n')}\r\n\r\n${body}`);
}

export class DeviceHub implements PhoneGateway {
  private readonly logger: Logger;
  private readonly now: () => number;
  private readonly serverName: string;
  private readonly maxMissedPongs: number;
  private readonly reconnectWaitMs: number;
  private readonly timeoutGraceMs: number;
  private readonly helloTimeoutMs: number;
  private readonly tokenDigest: Buffer;
  private readonly clientAddress: (req: IncomingMessage) => string;
  private readonly authFailures: FailureLimiter;
  private readonly wss: WebSocketServer;
  private readonly pingTimer: NodeJS.Timeout;
  private readonly connections = new Set<Connection>();
  private readonly pending = new Map<string, PendingCall>();
  private readonly waiters = new Set<Waiter>();
  private active: Connection | undefined;
  private lastDevice: DeviceInfo | undefined;
  private lastSeen: number | undefined;
  private closing = false;

  constructor(options: DeviceHubOptions) {
    if (options.deviceToken === '') throw new Error('DeviceHub needs a device token');
    this.logger = options.logger ?? silentLogger;
    this.now = options.now ?? Date.now;
    this.serverName = options.serverName ?? HUB_DEFAULTS.serverName;
    this.maxMissedPongs = options.maxMissedPongs ?? HUB_DEFAULTS.maxMissedPongs;
    this.reconnectWaitMs = options.reconnectWaitMs ?? HUB_DEFAULTS.reconnectWaitMs;
    this.timeoutGraceMs = options.timeoutGraceMs ?? HUB_DEFAULTS.timeoutGraceMs;
    this.helloTimeoutMs = options.helloTimeoutMs ?? HUB_DEFAULTS.helloTimeoutMs;
    this.tokenDigest = createHash('sha256').update(options.deviceToken).digest();
    this.clientAddress = options.clientAddress ?? socketAddress;
    // Per address only: a global limit would let anyone lock the real phone out.
    this.authFailures = new FailureLimiter({
      perKeyLimit: options.authFailureLimit ?? HUB_DEFAULTS.authFailureLimit,
      perKeyWindowMs: options.authFailureWindowMs ?? HUB_DEFAULTS.authFailureWindowMs,
      maxKeys: AUTH_LIMITER_MAX_ADDRESSES,
      now: this.now,
    });
    this.wss = new WebSocketServer({
      noServer: true,
      clientTracking: false,
      perMessageDeflate: false,
      maxPayload: options.maxPayloadBytes ?? HUB_DEFAULTS.maxPayloadBytes,
    });
    this.pingTimer = setInterval(() => this.heartbeat(), options.pingIntervalMs ?? HUB_DEFAULTS.pingIntervalMs);
    this.pingTimer.unref();
  }

  /** Handles an HTTP upgrade for /device: checks the bearer token first, then upgrades. */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const onSocketError = (error: Error) => this.logger.warn('device_socket_error', { error: errorMessage(error) });
    socket.on('error', onSocketError);
    if (this.closing) {
      rejectUpgrade(socket, 503);
      return;
    }
    const address = this.clientAddress(req);
    // An address with too many recent wrong tokens is refused like a wrong token, even with the
    // right one, so guesses made meanwhile reveal nothing (PROTOCOL.md: 401, no upgrade).
    if (this.authFailures.isBlocked(address)) {
      rejectUpgrade(socket, 401);
      return;
    }
    if (!this.isAuthorized(req.headers.authorization)) {
      this.authFailures.recordFailure(address);
      const throttled = this.authFailures.isBlocked(address);
      this.logger.warn(throttled ? 'phone_auth_throttled' : 'phone_auth_failed', { ip: address });
      rejectUpgrade(socket, 401);
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      socket.off('error', onSocketError);
      this.onConnection(ws);
    });
  }

  async call(tool: string, args: Readonly<Record<string, unknown>>, timeoutMs: number, signal?: AbortSignal): Promise<PhoneResult> {
    if (signal?.aborted) return this.cancelled();
    const conn = this.active ?? (await this.waitForPhone(signal));
    if (signal?.aborted) return this.cancelled();
    if (conn === undefined) {
      return relayError(
        RelayErrorCode.phoneOffline,
        `The phone is not connected (waited ${seconds(this.reconnectWaitMs)}). ` +
          'Ask the user to open Ledon on their phone and turn on Agent mode, then try again.',
      );
    }
    return this.dispatch(conn, tool, args, timeoutMs, signal);
  }

  snapshot(): PhoneSnapshot {
    const conn = this.active;
    if (conn) return { online: true, device: conn.device, connectedAt: conn.readyAt, lastSeen: this.lastSeen };
    return { online: false, device: this.lastDevice, lastSeen: this.lastSeen };
  }

  /** Closes every phone socket with 1001 and fails in-flight calls. */
  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    clearInterval(this.pingTimer);
    for (const notify of [...this.waiters]) notify(undefined);
    for (const call of [...this.pending.values()]) {
      call.settle(relayError(RelayErrorCode.phoneDisconnected, 'The relay is shutting down.'));
    }
    await Promise.all([...this.connections].map((conn) => this.closeConnection(conn)));
    this.wss.close();
  }

  private closeConnection(conn: Connection): Promise<void> {
    return new Promise((resolve) => {
      if (conn.ws.readyState === WebSocket.CLOSED) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        conn.ws.terminate();
        resolve();
      }, SHUTDOWN_GRACE_MS);
      conn.ws.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
      conn.ws.close(CloseCode.goingAway, 'relay shutting down');
    });
  }

  private isAuthorized(header: string | undefined): boolean {
    const match = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header ?? '');
    const presented = createHash('sha256').update(match?.[1] ?? '').digest();
    const equal = timingSafeEqual(presented, this.tokenDigest);
    return match !== null && equal;
  }

  private onConnection(ws: WebSocket): void {
    const conn: Connection = { ws, ready: false, missedPongs: 0 };
    if (this.closing) {
      ws.close(CloseCode.goingAway, 'relay shutting down');
      return;
    }
    this.connections.add(conn);
    ws.on('message', (data, isBinary) => this.onMessage(conn, data, isBinary));
    ws.on('pong', () => {
      conn.missedPongs = 0;
      this.touch(conn);
    });
    ws.on('ping', () => this.touch(conn));
    ws.on('close', (code) => this.onClose(conn, code));
    ws.on('error', (error) => this.logger.warn('phone_socket_error', { error: errorMessage(error) }));
    conn.helloTimer = setTimeout(() => {
      if (conn.ready) return;
      this.logger.warn('phone_hello_timeout');
      ws.close(CloseCode.protocolError, 'hello expected');
    }, this.helloTimeoutMs);
    conn.helloTimer.unref();
    this.send(conn, { type: 'welcome', protocol: PROTOCOL_VERSION, server: this.serverName });
  }

  private touch(conn: Connection): void {
    if (conn === this.active) this.lastSeen = this.now();
  }

  private onMessage(conn: Connection, data: RawData, isBinary: boolean): void {
    try {
      this.handleFrame(conn, data, isBinary);
    } catch (error) {
      // An exception here would escape ws's socket handler and take the whole relay down.
      this.logger.error('phone_frame_failed', { error: errorMessage(error) });
    }
  }

  private handleFrame(conn: Connection, data: RawData, isBinary: boolean): void {
    this.touch(conn);
    if (isBinary) {
      this.logger.warn('phone_frame_ignored', { reason: 'binary' });
      return;
    }
    const frame = parsePhoneFrame(rawDataToString(data));
    if (frame === null) {
      this.logger.warn('phone_frame_malformed');
      return;
    }
    if (frame.type === 'hello') this.onHello(conn, frame.protocol, frame.device);
    else if (frame.type === 'result') this.onResult(conn, frame.id, frame.result, frame.droppedImage);
  }

  private onHello(conn: Connection, protocol: unknown, device: DeviceInfo): void {
    if (conn.ready) return;
    if (protocol !== PROTOCOL_VERSION) {
      this.logger.warn('phone_protocol_unsupported', { protocol: describeValue(protocol) });
      conn.ws.close(CloseCode.unsupportedProtocol, 'unsupported protocol');
      return;
    }
    clearTimeout(conn.helloTimer);
    conn.ready = true;
    conn.device = device;
    conn.readyAt = this.now();
    const previous = this.active;
    this.active = conn;
    this.lastDevice = device;
    this.lastSeen = conn.readyAt;
    if (previous !== undefined) {
      this.failCalls(
        previous,
        relayError(
          RelayErrorCode.phoneDisconnected,
          'The phone opened a new connection before answering this call. The action may or may not have happened; check with read_page or screenshot.',
        ),
      );
      previous.ws.close(CloseCode.replaced, 'replaced');
      this.logger.info('phone_replaced', { device: describeDevice(previous.device) });
    }
    this.logger.info('phone_connected', { device: describeDevice(device) });
    for (const notify of [...this.waiters]) notify(conn);
  }

  private onResult(conn: Connection, id: string, result: PhoneResult, droppedImage: boolean): void {
    const call = this.pending.get(id);
    if (call === undefined || call.conn !== conn) {
      this.logger.info('phone_result_ignored', { id: id.slice(0, 40), reason: call === undefined ? 'not_waiting' : 'other_connection' });
      return;
    }
    if (droppedImage) this.logger.warn('phone_image_dropped', { tool: call.tool, reason: 'invalid image' });
    call.settle(result);
  }

  private onClose(conn: Connection, code: number): void {
    clearTimeout(conn.helloTimer);
    this.connections.delete(conn);
    this.failCalls(
      conn,
      relayError(
        RelayErrorCode.phoneDisconnected,
        'The phone disconnected before answering. The action may or may not have happened; once the phone is back, check with read_page or screenshot.',
      ),
    );
    if (this.active !== conn) return;
    this.active = undefined;
    this.lastSeen = this.now();
    this.logger.info('phone_disconnected', { device: describeDevice(conn.device), code });
  }

  private failCalls(conn: Connection, result: PhoneResult): void {
    for (const call of [...this.pending.values()]) {
      if (call.conn === conn) call.settle(result);
    }
  }

  private heartbeat(): void {
    for (const conn of this.connections) {
      if (conn.missedPongs >= this.maxMissedPongs) {
        this.logger.warn('phone_unresponsive', { device: describeDevice(conn.device), missed_pongs: conn.missedPongs });
        conn.ws.terminate();
        continue;
      }
      conn.missedPongs += 1;
      try {
        conn.ws.ping();
      } catch {
        // Socket is still connecting or already closing; the next tick or the close event handles it.
      }
    }
  }

  private waitForPhone(signal?: AbortSignal): Promise<Connection | undefined> {
    if (this.closing) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const finish: Waiter = (conn) => {
        clearTimeout(timer);
        this.waiters.delete(finish);
        signal?.removeEventListener('abort', onAbort);
        resolve(conn);
      };
      const onAbort = () => finish(undefined);
      const timer = setTimeout(() => finish(undefined), this.reconnectWaitMs);
      this.waiters.add(finish);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private dispatch(
    conn: Connection,
    tool: string,
    args: Readonly<Record<string, unknown>>,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<PhoneResult> {
    return new Promise((resolve) => {
      const id = `c_${randomBytes(9).toString('base64url')}`;
      const budgetMs = timeoutMs + this.timeoutGraceMs;
      let settled = false;
      const settle = (result: PhoneResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.pending.delete(id);
        resolve(result);
      };
      const onAbort = () => {
        this.send(conn, { type: 'cancel', id });
        settle(this.cancelled());
      };
      const timer = setTimeout(() => {
        // Tell the phone to stop as well: nobody is waiting for this answer any more.
        this.send(conn, { type: 'cancel', id });
        settle(
          relayError(
            RelayErrorCode.relayTimeout,
            `The phone did not answer within ${seconds(budgetMs)}. It may still be busy; check with read_page or screenshot before retrying.`,
          ),
        );
      }, budgetMs);
      this.pending.set(id, { conn, tool, settle });
      signal?.addEventListener('abort', onAbort, { once: true });
      if (!this.send(conn, { type: 'call', id, tool, args, timeoutMs })) {
        settle(relayError(RelayErrorCode.phoneDisconnected, 'The phone connection closed before the call could be sent.'));
      }
    });
  }

  private send(conn: Connection, frame: Readonly<Record<string, unknown>>): boolean {
    if (conn.ws.readyState !== WebSocket.OPEN) return false;
    conn.ws.send(JSON.stringify(frame), (error) => {
      if (error) this.logger.warn('phone_send_failed', { error: errorMessage(error) });
    });
    return true;
  }

  private cancelled(): PhoneResult {
    return relayError(RelayErrorCode.cancelled, 'The call was cancelled by the client.');
  }
}
