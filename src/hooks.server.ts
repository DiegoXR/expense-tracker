import type { Handle } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { denyUnlessAccess } from '$lib/server/access';
import { getDb } from '$lib/server/db';
import { requireDatabaseBinding, requireEnv } from '$lib/server/platform';

/**
 * Verifies the Cloudflare Access token, then attaches a request-scoped Drizzle
 * client to `event.locals`.
 *
 * Constructing the client is object wiring, not I/O, so doing it for every
 * request costs nothing. There is no session to load: Cloudflare Access gates
 * every request before it reaches the Worker, and `denyUnlessAccess` checks it
 * did. `vite dev` skips the check — it runs on localhost, where Access is never
 * in front and no token exists.
 */
export const handle: Handle = async ({ event, resolve }) => {
	const env = requireEnv(event.platform);

	if (!dev) {
		const denied = await denyUnlessAccess(event.request, env);
		if (denied) return denied;
	}

	event.locals.db = getDb(requireDatabaseBinding(env));
	return resolve(event);
};
