import {
	createMcpHandler,
	hostHeaderValidationResponse,
	originValidationResponse
} from '@modelcontextprotocol/server';
import { createExpenseMcpServer } from '$lib/server/mcp/server';
import type { RequestHandler } from './$types';

/**
 * The MCP endpoint, served statelessly: every request builds its own server,
 * and 2025-era clients get the SDK's stateless fallback.
 *
 * Authentication already happened in `hooks.server.ts` — this route is only
 * reachable with a valid Cloudflare Access token, normally the service token an
 * MCP server portal attaches. The SDK handler does no validation of its own, so
 * the two checks the MCP spec asks for run first:
 *
 * - Host must match the URL being served. DNS rebinding cannot reach a Worker
 *   that only receives its own routes, so this mostly rejects malformed requests.
 * - Any Origin is refused. Clients are servers (the portal, Claude's backend),
 *   which send none; a browser page calling this endpoint is never legitimate.
 */
const handleMcp: RequestHandler = ({ request, locals }) =>
	hostHeaderValidationResponse(request, [new URL(request.url).hostname]) ??
	originValidationResponse(request, []) ??
	createMcpHandler(() => createExpenseMcpServer(locals.db)).fetch(request);

export const GET = handleMcp;
export const POST = handleMcp;
export const DELETE = handleMcp;
