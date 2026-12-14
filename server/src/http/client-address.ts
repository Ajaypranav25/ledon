/**
 * The client address of a raw request that never passes through Express (a
 * WebSocket upgrade), honouring Express's "trust proxy" setting exactly like
 * req.ip does (proxy-addr): start at the socket address and walk back through
 * X-Forwarded-For while each hop is trusted.
 */
import type { IncomingMessage } from 'node:http';

/** Express's compiled "trust proxy fn": is `address`, `hop` steps from the socket, a trusted proxy? */
export type TrustProxyFn = (address: string, hop: number) => boolean;

export function clientAddress(req: IncomingMessage, trust: TrustProxyFn): string {
  const header = req.headers['x-forwarded-for'] ?? '';
  const forwarded = (Array.isArray(header) ? header.join(',') : header)
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .reverse();
  const hops = [req.socket.remoteAddress ?? 'unknown', ...forwarded];
  for (let hop = 0; hop < hops.length - 1; hop += 1) {
    const address = hops[hop] ?? 'unknown';
    if (!trust(address, hop)) return address;
  }
  return hops[hops.length - 1] ?? 'unknown';
}
