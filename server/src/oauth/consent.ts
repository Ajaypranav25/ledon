/**
 * The consent page the owner sees when Claude (or another MCP client) asks
 * for access, and the handler for its form (POST /authorize/decide).
 */
import type { RequestHandler, Response } from 'express';
import { escapeHtml, messagePage, pageShell, sendHtml } from '../http/html.js';
import type { Logger } from '../log.js';
import type { FailureLimiter, UsedCodes } from './limits.js';
import { isLoopbackRedirect } from './redirects.js';
import { randomId, safeEqual, type BlobSigner, type Claims } from './signing.js';

export const CONSENT_PATH = '/authorize/decide';
export const CONSENT_TTL_SECONDS = 10 * 60;
export const CODE_TTL_SECONDS = 5 * 60;

/** What the signed consent blob carries between GET /authorize and the form post. */
export interface PendingConsent {
  readonly jti: string;
  readonly cid: string;
  readonly n?: string;
  readonly ru: string;
  readonly cc: string;
  readonly st?: string;
  readonly sc: string;
  readonly res: string;
  readonly exp: number;
}

export interface ConsentView {
  readonly clientName?: string;
  readonly redirectUri: string;
  readonly request: string;
  readonly error?: string;
}

/**
 * Loopback callbacks deliver the code to whatever program listens on that port of the
 * device the browser runs on, so any local program could be the client (MCP
 * authorization spec, "localhost redirect URI risks").
 */
function loopbackWarning(host: string): string {
  return (
    '<p class="warning" role="alert"><strong>This access goes to a program on the device you are using, not to a website.</strong> ' +
    `The callback is a local address (${escapeHtml(host)}), and any program running on this device can listen there and ` +
    'claim to be the app named above. Approve only if you started this sign-in yourself just now, for example from ' +
    'Claude Code or MCP Inspector.</p>'
  );
}

export function renderConsent(res: Response, view: ConsentView, status = 200): void {
  const redirect = new URL(view.redirectUri);
  // The client name is chosen by the client itself; the callback host is what the allowlist vouches for.
  const who = view.clientName === undefined ? 'An app' : `An app that calls itself “${escapeHtml(view.clientName)}”`;
  const body = [
    "<h1>Allow access to your phone's browser?</h1>",
    `<p><strong>${who}</strong> wants to control the browser on your phone.</p>`,
    '<p class="destination"><span class="small">If you approve, the access is sent to</span>',
    `<span class="host">${escapeHtml(redirect.host)}</span></p>`,
    isLoopbackRedirect(view.redirectUri) ? loopbackWarning(redirect.host) : '',
    '<p class="small">While Agent mode is on in Ledon, it can open pages, read them, click, type and take screenshots there, ' +
      'using the accounts you are signed in to.</p>',
    view.error === undefined ? '' : `<p class="error" role="alert">${escapeHtml(view.error)}</p>`,
    `<form method="post" action="${CONSENT_PATH}">`,
    `<input type="hidden" name="request" value="${escapeHtml(view.request)}">`,
    '<label for="password">Relay password</label>',
    '<input id="password" name="password" type="password" autocomplete="current-password" required autofocus>',
    '<div class="buttons">',
    '<button class="primary" type="submit" name="decision" value="approve">Approve</button>',
    '<button type="submit" name="decision" value="deny" formnovalidate>Deny</button>',
    '</div>',
    '</form>',
    '<p class="small">Only approve if you just asked to connect Ledon. The password is the relay\'s LEDON_PASSWORD ' +
      '(or its device token when no password is set).</p>',
  ].join('\n');
  sendHtml(res, status, pageShell('Connect Ledon', body), { hasForm: true, formActionOrigins: [redirect.origin] });
}

function readPending(claims: Claims | undefined): PendingConsent | undefined {
  if (claims === undefined) return undefined;
  const { jti, cid, n, ru, cc, st, sc, res, exp } = claims;
  if (
    typeof jti !== 'string' ||
    typeof cid !== 'string' ||
    typeof ru !== 'string' ||
    typeof cc !== 'string' ||
    typeof sc !== 'string' ||
    typeof res !== 'string' ||
    typeof exp !== 'number'
  ) {
    return undefined;
  }
  return {
    jti,
    cid,
    ru,
    cc,
    sc,
    res,
    exp,
    ...(typeof n === 'string' ? { n } : {}),
    ...(typeof st === 'string' ? { st } : {}),
  };
}

function redirectWith(res: Response, uri: string, params: Readonly<Record<string, string | undefined>>): void {
  const url = new URL(uri);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, value);
  }
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.redirect(302, url.href);
}

function field(body: unknown, name: string): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const value = (body as Record<string, unknown>)[name];
  return typeof value === 'string' ? value : undefined;
}

export interface ConsentDecisionDeps {
  readonly signer: BlobSigner;
  readonly password: string;
  readonly limiter: FailureLimiter;
  /** Consent requests already answered: each one can be approved or denied once. */
  readonly usedRequests: UsedCodes;
  readonly logger: Logger;
}

const START_AGAIN = 'Go back to Claude and start connecting to Ledon again.';

export function consentDecisionHandler(deps: ConsentDecisionDeps): RequestHandler {
  return (req, res) => {
    const request = field(req.body, 'request');
    const pending = readPending(deps.signer.verify(request, 'consent'));
    if (request === undefined || pending === undefined) {
      sendHtml(res, 400, messagePage('This request has expired', START_AGAIN));
      return;
    }
    const client = pending.n ?? 'unnamed';
    const answerOnce = (): boolean => {
      if (deps.usedRequests.consume(pending.jti, pending.exp)) return true;
      deps.logger.warn('oauth_consent_replayed', { client });
      sendHtml(res, 400, messagePage('This request was already answered', START_AGAIN));
      return false;
    };
    const decision = field(req.body, 'decision');
    if (decision === 'deny') {
      if (!answerOnce()) return;
      deps.logger.info('oauth_denied', { client });
      redirectWith(res, pending.ru, { error: 'access_denied', error_description: 'The owner denied access.', state: pending.st });
      return;
    }
    if (decision !== 'approve') {
      sendHtml(res, 400, messagePage('Invalid request', 'Use the Approve or Deny button.'));
      return;
    }
    const ip = req.ip ?? 'unknown';
    if (deps.limiter.isBlocked(ip)) {
      deps.logger.warn('oauth_consent_rate_limited', { ip });
      sendHtml(res, 429, messagePage('Too many attempts', 'Too many wrong passwords. Wait 15 minutes, then try connecting again.'));
      return;
    }
    if (!safeEqual(field(req.body, 'password') ?? '', deps.password)) {
      deps.limiter.recordFailure(ip);
      deps.logger.warn('oauth_password_wrong', { ip, client });
      renderConsent(res, { clientName: pending.n, redirectUri: pending.ru, request, error: 'Wrong password. Try again.' }, 401);
      return;
    }
    if (!answerOnce()) return;
    const code = deps.signer.sign(
      'code',
      { jti: randomId(), cid: pending.cid, ru: pending.ru, cc: pending.cc, sc: pending.sc, res: pending.res },
      CODE_TTL_SECONDS,
    );
    deps.logger.info('oauth_approved', { client, redirect_host: new URL(pending.ru).host });
    redirectWith(res, pending.ru, { code, state: pending.st });
  };
}
