/**
 * OAuth 2.1 authorization server for the SDK's mcpAuthRouter. Codes and
 * tokens are signed blobs (see signing.ts). Codes bind the client,
 * redirect_uri, PKCE challenge, scope and resource; tokens carry the client
 * fingerprint, scope and audience. Refresh tokens also carry a family id and
 * generation for rotation with reuse detection (see families.ts), the only
 * token state the relay keeps, in memory.
 */
import type { Response } from 'express';
import type { AuthorizationParams, OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import {
  InvalidGrantError,
  InvalidRequestError,
  InvalidScopeError,
  InvalidTargetError,
  InvalidTokenError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { silentLogger, type Logger } from '../log.js';
import { OAUTH_SCOPE, clientFingerprint, type SignedClientStore } from './clients.js';
import { CONSENT_TTL_SECONDS, renderConsent } from './consent.js';
import type { RefreshFamilies } from './families.js';
import type { UsedCodes } from './limits.js';
import { randomId, type BlobSigner, type Claims } from './signing.js';

const MAX_STATE_LENGTH = 2048;
const PKCE_S256_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
/** A token is signed a moment after its family record is written; keep the record a little longer. */
const RECORD_SLACK_SECONDS = 1;

export interface TokenSettings {
  readonly resourceUrl: string;
  readonly accessTokenTtlSeconds: number;
  readonly refreshTokenTtlSeconds: number;
}

export interface ProviderDeps {
  readonly settings: TokenSettings;
  readonly signer: BlobSigner;
  readonly clients: SignedClientStore;
  readonly usedCodes: UsedCodes;
  readonly families: RefreshFamilies;
  readonly logger?: Logger;
}

interface CodeGrant {
  readonly jti: string;
  readonly ru: string;
  readonly cc: string;
  readonly sc: string;
  readonly exp: number;
}

interface RefreshGrant {
  readonly sc: string;
  readonly fam: string;
  readonly gen: number;
}

function isGeneration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

/** Resource identifiers compare equal ignoring a fragment and one trailing slash. */
export function sameResource(a: string, b: string): boolean {
  const normalize = (value: string) => {
    try {
      const url = new URL(value);
      url.hash = '';
      return url.href.replace(/\/$/, '');
    } catch {
      return value;
    }
  };
  return normalize(a) === normalize(b);
}

/**
 * Signs an access token. Shared by the token endpoint and scripts/mint-token.ts.
 * `family` ties it to a sign-in, so revoking that sign-in also stops the token.
 */
export function signAccessToken(
  signer: BlobSigner,
  clientId: string,
  scope: string,
  settings: TokenSettings,
  ttlSeconds?: number,
  family?: string,
): string {
  return signer.sign(
    'access',
    {
      jti: randomId(),
      cid: clientFingerprint(clientId),
      sc: scope,
      aud: settings.resourceUrl,
      ...(family === undefined ? {} : { fam: family }),
    },
    ttlSeconds ?? settings.accessTokenTtlSeconds,
  );
}

export class LedonOAuthProvider implements OAuthServerProvider {
  private readonly logger: Logger;

  constructor(private readonly deps: ProviderDeps) {
    this.logger = deps.logger ?? silentLogger;
  }

  get clientsStore(): SignedClientStore {
    return this.deps.clients;
  }

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    this.assertResource(params.resource);
    if (!PKCE_S256_CHALLENGE.test(params.codeChallenge)) {
      throw new InvalidRequestError('code_challenge must be a base64url-encoded SHA-256 hash (43 characters).');
    }
    if (params.state !== undefined && params.state.length > MAX_STATE_LENGTH) {
      throw new InvalidRequestError(`state must be at most ${MAX_STATE_LENGTH} characters.`);
    }
    const request = this.deps.signer.sign(
      'consent',
      {
        jti: randomId(),
        cid: clientFingerprint(client.client_id),
        ru: params.redirectUri,
        cc: params.codeChallenge,
        sc: OAUTH_SCOPE,
        res: this.deps.settings.resourceUrl,
        ...(client.client_name === undefined ? {} : { n: client.client_name }),
        ...(params.state === undefined ? {} : { st: params.state }),
      },
      CONSENT_TTL_SECONDS,
    );
    renderConsent(res, { clientName: client.client_name, redirectUri: params.redirectUri, request });
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    return this.readCode(client, authorizationCode).cc;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    // PKCE was already checked by the SDK against challengeForAuthorizationCode().
    const grant = this.readCode(client, authorizationCode);
    if (redirectUri !== undefined && redirectUri !== grant.ru) {
      throw new InvalidGrantError('redirect_uri does not match the one used in the authorization request.');
    }
    this.assertResource(resource);
    if (!this.deps.usedCodes.consume(grant.jti, grant.exp)) {
      throw new InvalidGrantError('The authorization code has already been used.');
    }
    const family = randomId();
    this.deps.families.start(family, this.refreshRecordExpiry());
    this.logger.info('oauth_token_issued', { grant: 'authorization_code', client: client.client_name ?? 'unnamed' });
    return this.issueTokens(client.client_id, grant.sc, family, 1);
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string, scopes?: string[], resource?: URL): Promise<OAuthTokens> {
    const grant = this.readRefreshToken(client, refreshToken);
    this.assertResource(resource);
    const granted = grant.sc.split(' ').filter(Boolean);
    const requested = (scopes ?? []).filter(Boolean);
    if (requested.some((scope) => !granted.includes(scope))) {
      throw new InvalidScopeError('The requested scope exceeds the original grant.');
    }
    // Last, so a request that fails any other check does not move the family on.
    const decision = this.deps.families.use(grant.fam, grant.gen, this.refreshRecordExpiry());
    if (!decision.ok) {
      const reused = decision.reason === 'reused';
      this.logger.warn(reused ? 'oauth_refresh_reuse_detected' : 'oauth_refresh_revoked', {
        client: client.client_name ?? 'unnamed',
        generation: grant.gen,
      });
      throw new InvalidGrantError(
        reused
          ? 'This refresh token was already used, so the sign-in it belongs to has been revoked. Connect again.'
          : 'The sign-in this refresh token belongs to has been revoked. Connect again.',
      );
    }
    this.logger.info('oauth_token_issued', { grant: 'refresh_token', client: client.client_name ?? 'unnamed' });
    return this.issueTokens(client.client_id, (requested.length > 0 ? requested : granted).join(' '), grant.fam, decision.generation);
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const claims = this.deps.signer.verify(token, 'access');
    if (
      claims === undefined ||
      typeof claims.cid !== 'string' ||
      typeof claims.sc !== 'string' ||
      typeof claims.aud !== 'string' ||
      typeof claims.exp !== 'number' ||
      !URL.canParse(claims.aud)
    ) {
      throw new InvalidTokenError('The access token is invalid or has expired.');
    }
    if (typeof claims.fam === 'string' && this.deps.families.isRevoked(claims.fam)) {
      throw new InvalidTokenError('The access token has been revoked.');
    }
    return {
      token,
      clientId: claims.cid,
      scopes: claims.sc.split(' ').filter(Boolean),
      expiresAt: claims.exp,
      resource: new URL(claims.aud),
    };
  }

  /**
   * Revokes the sign-in (refresh-token family) a refresh or access token belongs to,
   * with all of its tokens. The record is in memory only; rotating
   * LEDON_DEVICE_TOKEN is the durable way to revoke everything. As RFC 7009
   * asks, an invalid token or another client's token is not an error.
   */
  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    const claims = this.deps.signer.verify(request.token, 'refresh') ?? this.deps.signer.verify(request.token, 'access');
    if (claims === undefined || claims.cid !== clientFingerprint(client.client_id) || typeof claims.fam !== 'string') return;
    this.deps.families.revoke(claims.fam, this.refreshRecordExpiry());
    this.logger.info('oauth_revoked', { client: client.client_name ?? 'unnamed', token: claims.typ });
  }

  private issueTokens(clientId: string, scope: string, family: string, generation: number): OAuthTokens {
    const { settings, signer } = this.deps;
    const refreshClaims = { jti: randomId(), cid: clientFingerprint(clientId), sc: scope, aud: settings.resourceUrl, fam: family, gen: generation };
    return {
      access_token: signAccessToken(signer, clientId, scope, settings, undefined, family),
      token_type: 'Bearer',
      expires_in: settings.accessTokenTtlSeconds,
      refresh_token: signer.sign('refresh', refreshClaims, settings.refreshTokenTtlSeconds),
      scope,
    };
  }

  /** When a family record may be dropped: after every refresh token issued from now on has expired. */
  private refreshRecordExpiry(): number {
    return this.deps.signer.nowSeconds() + this.deps.settings.refreshTokenTtlSeconds + RECORD_SLACK_SECONDS;
  }

  private readCode(client: OAuthClientInformationFull, code: string): CodeGrant {
    const claims = this.deps.signer.verify(code, 'code');
    if (claims === undefined) throw new InvalidGrantError('The authorization code is invalid or has expired.');
    const { jti, cid, ru, cc, sc, res, exp } = claims;
    if (typeof jti !== 'string' || typeof cid !== 'string' || typeof ru !== 'string' || typeof cc !== 'string' || typeof sc !== 'string' || typeof exp !== 'number') {
      throw new InvalidGrantError('The authorization code is malformed.');
    }
    if (cid !== clientFingerprint(client.client_id)) {
      throw new InvalidGrantError('The authorization code was issued to another client.');
    }
    if (typeof res !== 'string' || !sameResource(res, this.deps.settings.resourceUrl)) {
      throw new InvalidGrantError('The authorization code was issued for another server.');
    }
    return { jti, ru, cc, sc, exp };
  }

  /** Every way a refresh token can be unusable is invalid_grant (RFC 6749 section 5.2). */
  private readRefreshToken(client: OAuthClientInformationFull, token: string): RefreshGrant {
    const claims: Claims | undefined = this.deps.signer.verify(token, 'refresh');
    if (claims === undefined || typeof claims.exp !== 'number') {
      throw new InvalidGrantError('The refresh token is invalid or has expired.');
    }
    const { cid, sc, aud, fam, gen } = claims;
    // Tokens without a family predate rotation with reuse detection; the client has to connect again.
    if (typeof cid !== 'string' || typeof sc !== 'string' || typeof aud !== 'string' || typeof fam !== 'string' || !isGeneration(gen)) {
      throw new InvalidGrantError('The refresh token is malformed or from an older relay version. Connect again.');
    }
    if (cid !== clientFingerprint(client.client_id)) {
      throw new InvalidGrantError('The refresh token was issued to another client.');
    }
    if (!sameResource(aud, this.deps.settings.resourceUrl)) {
      throw new InvalidGrantError('The refresh token was issued for another server.');
    }
    return { sc, fam, gen };
  }

  private assertResource(resource: URL | undefined): void {
    if (resource === undefined || sameResource(resource.href, this.deps.settings.resourceUrl)) return;
    throw new InvalidTargetError(`This server only issues tokens for ${this.deps.settings.resourceUrl}, not ${resource.href}.`);
  }
}
