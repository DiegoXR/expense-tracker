// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	/**
	 * Secrets set with `wrangler secret put`, so `wrangler types` cannot see
	 * them. Optional because a Worker deployed without them must still start —
	 * and then refuse every request (see `$lib/server/access`).
	 */
	interface Env {
		ACCESS_TEAM_DOMAIN?: string;
		ACCESSPOINT_FINANCEAPP_AUD?: string;
		ACCESSPOINT_FINANCEAPP_MCP_AUD?: string;
	}

	namespace App {
		interface Platform {
			env: Env;
			ctx: ExecutionContext;
			caches: CacheStorage;
			cf?: IncomingRequestCfProperties;
		}

		interface Locals {
			/** Drizzle client bound to this request's D1 instance. */
			db: import('$lib/server/db').Database;
		}

		// interface Error {}
		// interface PageData {}
		// interface PageState {}
	}
}

export {};
