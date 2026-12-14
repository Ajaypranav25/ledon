/**
 * Express handlers for /mcp: stateless Streamable HTTP (a fresh server and
 * transport per POST) and 405 for GET / DELETE.
 */
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, RequestHandler, Response } from 'express';
import { errorMessage } from '../log.js';
import { createMcpServer, type McpServerDeps } from './server.js';

function jsonRpcError(res: Response, status: number, code: number, message: string): void {
  res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null });
}

export function mcpPostHandler(deps: McpServerDeps): RequestHandler {
  return async (req: Request, res: Response) => {
    const server = createMcpServer(deps);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      // Closing aborts any tool call still running for this request (extra.signal),
      // which sends {type:"cancel"} to the phone.
      transport.close().catch(() => undefined);
      server.close().catch(() => undefined);
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (error) {
      deps.logger.error('mcp_request_failed', { error: errorMessage(error) });
      if (!res.headersSent) jsonRpcError(res, 500, -32603, 'Internal server error');
    }
  };
}

export const mcpMethodNotAllowed: RequestHandler = (_req, res) => {
  res.setHeader('Allow', 'POST');
  jsonRpcError(res, 405, -32000, 'Method not allowed: this server is stateless; send JSON-RPC messages with POST.');
};
