import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';

/**
 * Verifies the JWT Cloudflare Access attaches to every request it lets through.
 *
 * Access already blocks unauthenticated requests at the edge, so this is the
 * second lock: if Access is ever switched off, misconfigured, or a new hostname
 * reaches the Worker uncovered, requests arrive without a valid token and are
 * refused here instead of reaching the ledger. `ctx.access` would do this for
 * free, but the Static Assets router in front of SvelteKit does not forward it,
 * so the `Cf-Access-Jwt-Assertion` header is verified directly.
 */

export type AccessEnv = {
	ACCESS_TEAM_DOMAIN?: string;
	/** AUD of the Access application in front of the whole Worker (the browser login). */
	ACCESSPOINT_FINANCEAPP_AUD?: string;
	/** AUD of the Access application in front of `/mcp` only (the portal's service token). */
	ACCESSPOINT_FINANCEAPP_MCP_AUD?: string;
};

export type AccessConfig = {
	/** `https://<team>.cloudflareaccess.com`, also the token's expected issuer. */
	teamDomain: string;
	/** AUD tags a token for this path may carry. */
	audiences: string[];
};

/** The MCP endpoint, the only path the portal's service token is meant to reach. */
export function isMcpPath(pathname: string): boolean {
	return pathname === '/mcp' || pathname.startsWith('/mcp/');
}

/** The secret holding the audiences accepted on this path. */
function audienceSecret(
	pathname: string
): 'ACCESSPOINT_FINANCEAPP_MCP_AUD' | 'ACCESSPOINT_FINANCEAPP_AUD' {
	return isMcpPath(pathname) ? 'ACCESSPOINT_FINANCEAPP_MCP_AUD' : 'ACCESSPOINT_FINANCEAPP_AUD';
}

/**
 * Reads the Access settings that apply to `pathname`, or null when they are
 * missing — which callers must treat as "deny everything".
 *
 * Each Access application signs tokens for its own audience, and each path
 * accepts only its own: a token minted for `/mcp` opens `/mcp` and nothing else,
 * and the browser login's token does not open `/mcp`. So even with Access gone,
 * a leaked MCP token cannot reach the app's write actions. Each secret may hold
 * a comma-separated list, to rotate an application without downtime.
 */
export function readAccessConfig(env: AccessEnv, pathname: string): AccessConfig | null {
	const rawDomain = env.ACCESS_TEAM_DOMAIN?.trim();
	const audiences = (env[audienceSecret(pathname)] ?? '')
		.split(',')
		.map((aud) => aud.trim())
		.filter(Boolean);
	if (!rawDomain || audiences.length === 0) return null;

	const withScheme = /^https?:\/\//.test(rawDomain) ? rawDomain : `https://${rawDomain}`;
	return { teamDomain: withScheme.replace(/\/+$/, ''), audiences };
}

/**
 * One key set per team, kept at module scope so an isolate fetches the signing
 * keys once and reuses them across requests. jose refetches on an unknown `kid`,
 * which is how Access key rotation is picked up.
 */
const keySets = new Map<string, JWTVerifyGetKey>();

function remoteKeys(teamDomain: string): JWTVerifyGetKey {
	let keys = keySets.get(teamDomain);
	if (!keys) {
		keys = createRemoteJWKSet(new URL(`${teamDomain}/cdn-cgi/access/certs`));
		keySets.set(teamDomain, keys);
	}
	return keys;
}

/**
 * The verified token payload, or null when the request carries no token or one
 * that fails any check: signature, algorithm, issuer, audience, expiry.
 */
export async function verifyAccessRequest(
	request: Request,
	config: AccessConfig,
	keys: JWTVerifyGetKey = remoteKeys(config.teamDomain)
): Promise<JWTPayload | null> {
	const token = request.headers.get('cf-access-jwt-assertion');
	if (!token) return null;

	try {
		const { payload } = await jwtVerify(token, keys, {
			issuer: config.teamDomain,
			audience: config.audiences,
			algorithms: ['RS256']
		});
		return payload;
	} catch {
		return null;
	}
}

/**
 * The response to send instead of handling the request, or null to let it
 * through. Fails closed: a Worker deployed without the Access settings for a
 * path serves nothing there, rather than silently trusting whatever reaches it.
 */
export async function denyUnlessAccess(
	request: Request,
	env: AccessEnv,
	keys?: JWTVerifyGetKey
): Promise<Response | null> {
	const { pathname } = new URL(request.url);
	const config = readAccessConfig(env, pathname);
	if (!config) {
		return new Response(
			`Cloudflare Access is not configured for this path: set the ACCESS_TEAM_DOMAIN and ${audienceSecret(pathname)} secrets.`,
			{ status: 503 }
		);
	}

	const payload = await verifyAccessRequest(request, config, keys);
	return payload ? null : new Response('Forbidden', { status: 403 });
}
