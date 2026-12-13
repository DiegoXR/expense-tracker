import { beforeAll, describe, expect, it } from 'vitest';
import {
	SignJWT,
	createLocalJWKSet,
	exportJWK,
	generateKeyPair,
	type CryptoKey,
	type JWTVerifyGetKey
} from 'jose';
import { denyUnlessAccess, isMcpPath, readAccessConfig, verifyAccessRequest } from './access';

const TEAM = 'https://example-team.cloudflareaccess.com';
const APP_AUD = 'app-aud-tag';
const MCP_AUD = 'mcp-aud-tag';
const ENV = {
	ACCESS_TEAM_DOMAIN: TEAM,
	ACCESSPOINT_FINANCEAPP_AUD: APP_AUD,
	ACCESSPOINT_FINANCEAPP_MCP_AUD: MCP_AUD
};
const APP_CONFIG = { teamDomain: TEAM, audiences: [APP_AUD] };

let signingKey: CryptoKey;
let foreignKey: CryptoKey;
let keys: JWTVerifyGetKey;

beforeAll(async () => {
	const pair = await generateKeyPair('RS256');
	signingKey = pair.privateKey;
	foreignKey = (await generateKeyPair('RS256')).privateKey;
	keys = createLocalJWKSet({
		keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'current', alg: 'RS256' }]
	});
});

function token(
	claims: { iss?: string; aud?: string; exp?: string | number } = {},
	key: CryptoKey = signingKey
): Promise<string> {
	return new SignJWT({ email: 'someone@example.com' })
		.setProtectedHeader({ alg: 'RS256', kid: 'current' })
		.setIssuer(claims.iss ?? TEAM)
		.setAudience(claims.aud ?? APP_AUD)
		.setIssuedAt()
		.setExpirationTime(claims.exp ?? '5m')
		.sign(key);
}

function request(jwt?: string, path = '/'): Request {
	return new Request(`https://expenses.example.com${path}`, {
		headers: jwt ? { 'cf-access-jwt-assertion': jwt } : {}
	});
}

describe('isMcpPath', () => {
	it('matches the endpoint and below, nothing that merely starts alike', () => {
		expect(isMcpPath('/mcp')).toBe(true);
		expect(isMcpPath('/mcp/anything')).toBe(true);
		expect(isMcpPath('/mcpx')).toBe(false);
		expect(isMcpPath('/groups/mcp')).toBe(false);
	});
});

describe('readAccessConfig', () => {
	it('is null unless the team and the path’s audience are present', () => {
		expect(readAccessConfig({}, '/')).toBeNull();
		expect(readAccessConfig({ ACCESS_TEAM_DOMAIN: TEAM }, '/')).toBeNull();
		expect(readAccessConfig({ ACCESSPOINT_FINANCEAPP_AUD: APP_AUD }, '/')).toBeNull();
		expect(
			readAccessConfig({ ACCESS_TEAM_DOMAIN: TEAM, ACCESSPOINT_FINANCEAPP_AUD: ' , ' }, '/')
		).toBeNull();
		expect(
			readAccessConfig({ ACCESS_TEAM_DOMAIN: TEAM, ACCESSPOINT_FINANCEAPP_AUD: APP_AUD }, '/mcp')
		).toBeNull();
	});

	it('picks the audience for the path', () => {
		expect(readAccessConfig(ENV, '/')).toEqual(APP_CONFIG);
		expect(readAccessConfig(ENV, '/groups/abc')).toEqual(APP_CONFIG);
		expect(readAccessConfig(ENV, '/mcp')).toEqual({ teamDomain: TEAM, audiences: [MCP_AUD] });
	});

	it('splits audience lists and normalises the team domain', () => {
		expect(
			readAccessConfig(
				{
					ACCESS_TEAM_DOMAIN: 'example-team.cloudflareaccess.com/',
					ACCESSPOINT_FINANCEAPP_AUD: 'old, new'
				},
				'/'
			)
		).toEqual({ teamDomain: TEAM, audiences: ['old', 'new'] });
	});
});

describe('verifyAccessRequest', () => {
	it('accepts a valid token', async () => {
		expect(await verifyAccessRequest(request(await token()), APP_CONFIG, keys)).not.toBeNull();
	});

	it('rejects a missing or malformed token', async () => {
		expect(await verifyAccessRequest(request(), APP_CONFIG, keys)).toBeNull();
		expect(await verifyAccessRequest(request('not-a-jwt'), APP_CONFIG, keys)).toBeNull();
	});

	it('rejects a token signed by another key', async () => {
		expect(
			await verifyAccessRequest(request(await token({}, foreignKey)), APP_CONFIG, keys)
		).toBeNull();
	});

	it('rejects the wrong audience or issuer', async () => {
		expect(
			await verifyAccessRequest(request(await token({ aud: 'other-app' })), APP_CONFIG, keys)
		).toBeNull();
		expect(
			await verifyAccessRequest(
				request(await token({ iss: 'https://attacker.cloudflareaccess.com' })),
				APP_CONFIG,
				keys
			)
		).toBeNull();
	});

	it('rejects an expired token', async () => {
		const expired = await token({ exp: Math.floor(Date.now() / 1000) - 60 });
		expect(await verifyAccessRequest(request(expired), APP_CONFIG, keys)).toBeNull();
	});
});

describe('denyUnlessAccess', () => {
	it('fails closed with 503 when the path’s settings are missing', async () => {
		expect((await denyUnlessAccess(request(await token()), {}, keys))?.status).toBe(503);

		const withoutMcp = { ACCESS_TEAM_DOMAIN: TEAM, ACCESSPOINT_FINANCEAPP_AUD: APP_AUD };
		const mcp = await denyUnlessAccess(request(await token(), '/mcp'), withoutMcp, keys);
		expect(mcp?.status).toBe(503);
		expect(await mcp?.text()).toContain('ACCESSPOINT_FINANCEAPP_MCP_AUD');
	});

	it('answers 403 without a valid token', async () => {
		expect((await denyUnlessAccess(request(), ENV, keys))?.status).toBe(403);
	});

	it('lets each token through on its own path only', async () => {
		const appToken = await token({ aud: APP_AUD });
		const mcpToken = await token({ aud: MCP_AUD });

		expect(await denyUnlessAccess(request(appToken, '/'), ENV, keys)).toBeNull();
		expect(await denyUnlessAccess(request(mcpToken, '/mcp'), ENV, keys)).toBeNull();

		expect((await denyUnlessAccess(request(mcpToken, '/'), ENV, keys))?.status).toBe(403);
		expect((await denyUnlessAccess(request(mcpToken, '/groups/abc'), ENV, keys))?.status).toBe(403);
		expect((await denyUnlessAccess(request(appToken, '/mcp'), ENV, keys))?.status).toBe(403);
	});
});
