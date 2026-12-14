/**
 * Composition root: the Express app (OAuth, /mcp, pages), the HTTP server,
 * and routing of WebSocket upgrades to the DeviceHub.
 */
import http, { type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import cors from 'cors';
import express, { type ErrorRequestHandler, type Express } from 'express';
import type { Config } from './config.js';
import { DeviceHub, rejectUpgrade, type DeviceHubOptions } from './device/hub.js';
import { clientAddress, type TrustProxyFn } from './http/client-address.js';
import { homePage, sendHtml } from './http/html.js';
import { errorMessage, silentLogger, type Logger } from './log.js';
import { mcpMethodNotAllowed, mcpPostHandler } from './mcp/route.js';
import { CONSENT_PATH } from './oauth/consent.js';
import { createOAuth, type OAuthSetup } from './oauth/index.js';

export interface RelayOptions {
  readonly config: Config;
  readonly logger?: Logger;
  /** DeviceHub tuning (timeouts, ping interval); mostly for tests. */
  readonly hub?: Omit<DeviceHubOptions, 'deviceToken' | 'logger'>;
  /** Set false to disable the SDK's OAuth endpoint rate limits (tests only). */
  readonly sdkRateLimits?: boolean;
  readonly now?: () => number;
}

export interface Relay {
  readonly app: Express;
  readonly server: Server;
  readonly hub: DeviceHub;
  readonly oauth: OAuthSetup;
  listen(port: number, host?: string): Promise<AddressInfo>;
  close(): Promise<void>;
}

const DEVICE_PATH = '/device';
const FORCE_CLOSE_AFTER_MS = 5_000;

// Bearer tokens are not ambient credentials, so any origin may call /mcp
// (lets browser-based MCP clients such as MCP Inspector's direct mode work).
const mcpCors = cors({
  origin: '*',
  methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type', 'Accept', 'Mcp-Session-Id', 'Mcp-Protocol-Version', 'Last-Event-ID'],
  exposedHeaders: ['WWW-Authenticate', 'Mcp-Session-Id', 'Mcp-Protocol-Version'],
  maxAge: 600,
});

function errorHandler(logger: Logger): ErrorRequestHandler {
  return (error: unknown, req, res, _next) => {
    const raw = typeof error === 'object' && error !== null ? (error as { status?: unknown }).status : undefined;
    const status = typeof raw === 'number' && raw >= 400 && raw < 600 ? raw : 500;
    if (status >= 500) logger.error('http_error', { method: req.method, path: req.path, error: errorMessage(error) });
    if (res.headersSent) return;
    const message = status === 413 ? 'Payload too large' : status < 500 ? 'Bad request' : 'Internal server error';
    res.status(status).type('text/plain').send(`${message}\n`);
  };
}

function createApp(config: Config, logger: Logger, hub: DeviceHub, oauth: OAuthSetup): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  // Over https, tell browsers never to use plain http for this host (the consent page takes a password).
  const hsts = config.publicUrl.startsWith('https://');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (hsts) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  });

  app.get('/healthz', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.type('text/plain').send('ok');
  });
  app.get('/', (_req, res) => sendHtml(res, 200, homePage(config.publicUrl)));

  // The consent form posts here; registered before the SDK router so its /authorize middleware never sees it.
  app.post(CONSENT_PATH, express.urlencoded({ extended: false, limit: '32kb' }), oauth.decide);
  app.use(oauth.router);

  app.use('/mcp', mcpCors);
  app.post('/mcp', oauth.requireToken, mcpPostHandler({ phone: hub, logger }));
  app.get('/mcp', mcpMethodNotAllowed);
  app.delete('/mcp', mcpMethodNotAllowed);

  app.use((_req, res) => {
    res.status(404).type('text/plain').send('Not found\n');
  });
  app.use(errorHandler(logger));
  return app;
}

function upgradePath(url: string | undefined): string | undefined {
  try {
    return new URL(url ?? '/', 'http://relay.invalid').pathname;
  } catch {
    return undefined;
  }
}

export function createRelay(options: RelayOptions): Relay {
  const { config } = options;
  const logger = options.logger ?? silentLogger;
  const now = options.now ?? options.hub?.now;
  // Upgrades skip Express, so apply its compiled "trust proxy" setting the way req.ip does.
  const upgradeAddress = (req: IncomingMessage) => clientAddress(req, app.get('trust proxy fn') as TrustProxyFn);
  const hub = new DeviceHub({ clientAddress: upgradeAddress, ...options.hub, deviceToken: config.deviceToken, logger, now });
  const oauth = createOAuth(config, logger, { now, sdkRateLimits: options.sdkRateLimits });
  const app = createApp(config, logger, hub, oauth);
  const server = http.createServer(app);

  server.on('upgrade', (req, socket, head) => {
    if (upgradePath(req.url) === DEVICE_PATH) {
      hub.handleUpgrade(req, socket, head);
      return;
    }
    socket.on('error', () => undefined);
    rejectUpgrade(socket, 404);
  });

  const listen = (port: number, host?: string) =>
    new Promise<AddressInfo>((resolve, reject) => {
      const onError = (error: Error) => reject(error);
      server.once('error', onError);
      const onListening = () => {
        server.off('error', onError);
        resolve(server.address() as AddressInfo);
      };
      if (host === undefined) server.listen(port, onListening);
      else server.listen(port, host, onListening);
    });

  const close = async () => {
    await hub.close();
    await new Promise<void>((resolve) => {
      const force = setTimeout(() => server.closeAllConnections(), FORCE_CLOSE_AFTER_MS);
      force.unref();
      server.close(() => {
        clearTimeout(force);
        resolve();
      });
      server.closeIdleConnections();
    });
  };

  return { app, server, hub, oauth, listen, close };
}
