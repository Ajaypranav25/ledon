/**
 * Wires the OAuth pieces together: the SDK's mcpAuthRouter (metadata,
 * /register, /authorize, /token, /revoke), the consent form handler, and the
 * bearer-token middleware that protects /mcp.
 */
import type { RequestHandler } from 'express';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { getOAuthProtectedResourceMetadataUrl, mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import type { Config } from '../config.js';
import type { Logger } from '../log.js';
import { OAUTH_SCOPE, SignedClientStore } from './clients.js';
import { consentDecisionHandler } from './consent.js';
import { RefreshFamilies } from './families.js';
import { CONSENT_LIMITS, FailureLimiter, UsedCodes } from './limits.js';
import { LedonOAuthProvider } from './provider.js';
import { BlobSigner } from './signing.js';

export interface OAuthOptions {
  readonly now?: () => number;
  /** Set false to turn off the SDK's per-endpoint rate limits (tests). The consent password limiter always applies. */
  readonly sdkRateLimits?: boolean;
}

export interface OAuthSetup {
  readonly router: RequestHandler;
  readonly decide: RequestHandler;
  readonly requireToken: RequestHandler;
  readonly signer: BlobSigner;
  readonly provider: LedonOAuthProvider;
  readonly families: RefreshFamilies;
  readonly resourceMetadataUrl: string;
}

/** The root secret for every OAuth artefact: LEDON_SIGNING_KEY when set, else the device token. */
export function oauthSigningSecret(config: Config): string {
  return config.signingKey ?? config.deviceToken;
}

export function createOAuth(config: Config, logger: Logger, options: OAuthOptions = {}): OAuthSetup {
  const now = options.now ?? Date.now;
  const signer = new BlobSigner(oauthSigningSecret(config), now);
  const nowSeconds = () => signer.nowSeconds();
  const clients = new SignedClientStore(signer, { allowed: config.allowedRedirectUris, allowLoopback: config.allowLoopbackRedirects }, logger);
  const families = new RefreshFamilies({ nowSeconds });
  const provider = new LedonOAuthProvider({
    settings: config,
    signer,
    clients,
    usedCodes: new UsedCodes(nowSeconds),
    families,
    logger,
  });
  const rateLimit = options.sdkRateLimits === false ? false : undefined;
  const resourceUrl = new URL(config.resourceUrl);
  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(resourceUrl);

  const router = mcpAuthRouter({
    provider,
    issuerUrl: new URL(config.publicUrl),
    resourceServerUrl: resourceUrl,
    scopesSupported: [OAUTH_SCOPE],
    resourceName: 'Ledon (the browser on your phone)',
    authorizationOptions: { rateLimit },
    // client_id is the signed client metadata, and client secrets never expire
    // (rotating LEDON_DEVICE_TOKEN is the revocation switch).
    clientRegistrationOptions: { clientIdGeneration: false, clientSecretExpirySeconds: 0, rateLimit },
    tokenOptions: { rateLimit },
    revocationOptions: { rateLimit },
  });

  const decide = consentDecisionHandler({
    signer,
    password: config.password,
    limiter: new FailureLimiter({ ...CONSENT_LIMITS, now }),
    usedRequests: new UsedCodes(nowSeconds),
    logger,
  });

  const requireToken = requireBearerAuth({
    verifier: provider,
    requiredScopes: [OAUTH_SCOPE],
    resourceMetadataUrl,
    expectedResource: resourceUrl,
  });

  return { router, decide, requireToken, signer, provider, families, resourceMetadataUrl };
}
