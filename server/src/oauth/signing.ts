/**
 * Stateless signed blobs. Every OAuth artefact (client id, pending consent,
 * authorization code, access token, refresh token) is a JSON payload plus an
 * HMAC-SHA256 tag under a key derived from LEDON_DEVICE_TOKEN, so rotating
 * the device token invalidates all of them at once.
 *
 * Format: base64url(JSON claims) "." base64url(HMAC(key, "ledon/blob/v1\n" + payload))
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export type BlobType = 'client' | 'consent' | 'code' | 'access' | 'refresh';

export interface BaseClaims {
  readonly typ: BlobType;
  readonly iat: number;
  readonly exp?: number;
}

export type Claims = BaseClaims & Readonly<Record<string, unknown>>;

const KEY_LABEL = 'ledon/oauth/v1';
/** verify() refuses longer blobs, so nothing longer may be signed for later use. */
export const MAX_BLOB_LENGTH = 16_384;
const BLOB_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/;
const RESERVED_CLAIMS = new Set(['typ', 'iat', 'exp']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Constant-time string comparison via SHA-256 digests (no length leak). */
export function safeEqual(a: string, b: string): boolean {
  const da = createHash('sha256').update(a, 'utf8').digest();
  const db = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(da, db);
}

export function randomId(bytes = 16): string {
  return randomBytes(bytes).toString('base64url');
}

export class BlobSigner {
  private readonly key: Buffer;
  private readonly now: () => number;

  /** [secret] is LEDON_SIGNING_KEY, or the device token when no separate key is configured. */
  constructor(secret: string, now: () => number = Date.now) {
    if (secret === '') throw new Error('BlobSigner needs a secret');
    this.key = createHmac('sha256', secret).update(KEY_LABEL).digest();
    this.now = now;
  }

  nowSeconds(): number {
    return Math.floor(this.now() / 1000);
  }

  /** Signs `data` as a blob of type `typ`, valid for `ttlSeconds` (no expiry when omitted). */
  sign(typ: BlobType, data: Readonly<Record<string, unknown>>, ttlSeconds?: number): string {
    const iat = this.nowSeconds();
    const fields = Object.fromEntries(Object.entries(data).filter(([key]) => !RESERVED_CLAIMS.has(key)));
    const claims = { ...fields, typ, iat, ...(ttlSeconds === undefined ? {} : { exp: iat + ttlSeconds }) };
    const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
    return `${payload}.${this.mac('blob', payload)}`;
  }

  /** Returns the claims if the blob is authentic, of type `typ` and unexpired; otherwise undefined. */
  verify(blob: unknown, typ: BlobType): Claims | undefined {
    if (typeof blob !== 'string' || blob.length > MAX_BLOB_LENGTH || !BLOB_PATTERN.test(blob)) return undefined;
    const dot = blob.indexOf('.');
    const payload = blob.slice(0, dot);
    const tag = blob.slice(dot + 1);
    if (!safeEqual(tag, this.mac('blob', payload))) return undefined;
    let claims: unknown;
    try {
      claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
      return undefined;
    }
    if (!isRecord(claims) || claims.typ !== typ || typeof claims.iat !== 'number') return undefined;
    if (claims.exp !== undefined && (typeof claims.exp !== 'number' || claims.exp <= this.nowSeconds())) return undefined;
    return claims as Claims;
  }

  /** A secret derived from `value`, e.g. a confidential client's client_secret. */
  derive(label: string, value: string): string {
    return this.mac(label, value);
  }

  private mac(label: string, value: string): string {
    return createHmac('sha256', this.key).update(`ledon/${label}/v1\n${value}`, 'utf8').digest('base64url');
  }
}
