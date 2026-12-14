/**
 * Dynamic client registration without a database: the client_id IS the
 * signed client metadata, and a confidential client's secret is derived
 * from its client_id, so getClient() can rebuild everything after a restart.
 */
import { createHash } from 'node:crypto';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import { CustomOAuthError, InvalidClientMetadataError, ServerError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import { silentLogger, type Logger } from '../log.js';
import { cleanLabel } from '../text.js';
import { isRedirectAllowed, type RedirectPolicy } from './redirects.js';
import { MAX_BLOB_LENGTH, randomId, type BlobSigner } from './signing.js';

export type ClientAuthMethod = 'none' | 'client_secret_post';
export const OAUTH_SCOPE = 'browser';

const MAX_REDIRECT_URIS = 10;
const MAX_CLIENT_NAME = 100;

/** Short stable id for a client, embedded in codes and tokens instead of the (long) client_id. */
export function clientFingerprint(clientId: string): string {
  return createHash('sha256').update(clientId, 'utf8').digest('base64url').slice(0, 22);
}

function cleanClientName(name: unknown): string | undefined {
  return cleanLabel(name, MAX_CLIENT_NAME);
}

/**
 * The SDK's /token and /revoke read client credentials from the form body only,
 * so client_secret_basic is registered as client_secret_post.
 */
function authMethod(requested: string | undefined): ClientAuthMethod {
  if (requested === 'none') return 'none';
  if (requested === undefined || requested === 'client_secret_post' || requested === 'client_secret_basic') return 'client_secret_post';
  throw new InvalidClientMetadataError(`token_endpoint_auth_method "${requested}" is not supported; use "none" or "client_secret_post".`);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export class SignedClientStore implements OAuthRegisteredClientsStore {
  constructor(
    private readonly signer: BlobSigner,
    private readonly policy: RedirectPolicy,
    private readonly logger: Logger = silentLogger,
  ) {}

  getClient(clientId: string): OAuthClientInformationFull | undefined {
    const claims = this.signer.verify(clientId, 'client');
    if (claims === undefined) return undefined;
    const { ru, am } = claims;
    if (!isStringArray(ru) || ru.length === 0) return undefined;
    if (am !== 'none' && am !== 'client_secret_post') return undefined;
    // A redirect URI removed from the allowlist since registration revokes the client.
    if (!ru.every((uri) => isRedirectAllowed(uri, this.policy))) return undefined;
    return this.clientInfo(clientId, claims.iat, ru, am, cleanClientName(claims.n));
  }

  registerClient(client: Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>): OAuthClientInformationFull {
    const redirectUris = client.redirect_uris;
    if (redirectUris.length === 0) throw new InvalidClientMetadataError('redirect_uris must contain at least one URI.');
    if (redirectUris.length > MAX_REDIRECT_URIS) throw new InvalidClientMetadataError(`At most ${MAX_REDIRECT_URIS} redirect_uris are allowed.`);
    const rejected = redirectUris.find((uri) => !isRedirectAllowed(uri, this.policy));
    if (rejected !== undefined) {
      this.logger.warn('oauth_registration_rejected', { reason: 'redirect_uri', redirect_uri: rejected.slice(0, 200) });
      throw new CustomOAuthError(
        'invalid_redirect_uri',
        `Redirect URI ${rejected} is not allowed by this relay (see LEDON_ALLOWED_REDIRECT_URIS and LEDON_ALLOW_LOOPBACK_REDIRECTS).`,
      );
    }
    const method = authMethod(client.token_endpoint_auth_method);
    const name = cleanClientName(client.client_name);
    const clientId = this.signer.sign('client', { jti: randomId(8), ru: redirectUris, am: method, ...(name === undefined ? {} : { n: name }) });
    if (clientId.length > MAX_BLOB_LENGTH) {
      throw new InvalidClientMetadataError('The client metadata is too large; register fewer or shorter redirect_uris.');
    }
    const info = this.getClient(clientId);
    if (info === undefined) throw new ServerError('Could not register the client.');
    this.logger.info('oauth_client_registered', {
      client: name ?? 'unnamed',
      redirect_host: new URL(redirectUris[0] ?? '').host,
      auth: method,
    });
    return info;
  }

  private clientInfo(clientId: string, issuedAt: number, redirectUris: string[], method: ClientAuthMethod, name?: string): OAuthClientInformationFull {
    return {
      client_id: clientId,
      client_id_issued_at: issuedAt,
      redirect_uris: [...redirectUris],
      token_endpoint_auth_method: method,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      scope: OAUTH_SCOPE,
      ...(name === undefined ? {} : { client_name: name }),
      ...(method === 'client_secret_post'
        ? { client_secret: this.signer.derive('client-secret', clientId), client_secret_expires_at: 0 }
        : {}),
    };
  }
}
