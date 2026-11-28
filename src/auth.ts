/**
 * Credentials for the `mistral-vibe` provider.
 *
 * Two methods, matching what Vibe accepts:
 * - A Mistral API key, from `MISTRAL_API_KEY`, `~/.vibe/.env`, or `/login`.
 *   `MISTRAL_API_KEY` is the name Vibe itself reads, so an existing Vibe setup
 *   needs no second login.
 * - Browser sign-in through the Mistral console, which is what `vibe` does on
 *   first start. It returns a workspace API key, not a rotating OAuth token, so
 *   the stored credential has no refresh token: it is the key.
 */

import { type ApiKeyAuth, envApiKeyAuth, type OAuthAuth, type OAuthCredential } from "@earendil-works/pi-ai";
import { API_KEY_ENV_VAR, consoleApiBase, consoleBase, userAgent } from "./config.ts";
import { consoleSignIn } from "./sign-in.ts";

/**
 * The lifetime stored for a console-minted key. The console issues an API key
 * with no expiry of its own and no refresh token, so this only keeps pi from
 * asking for a refresh that cannot exist; a revoked key fails on its next
 * request and is replaced by signing in again.
 */
const CONSOLE_CREDENTIAL_LIFETIME_MS = 10 * 365 * 24 * 60 * 60 * 1000;

/** The stored-credential-source marker for a browser sign-in. */
export const CONSOLE_CREDENTIAL_SOURCE = "mistral-console-sign-in";

/** A Mistral API key: stored credential first, then `MISTRAL_API_KEY`. */
export function vibeApiKeyAuth(): ApiKeyAuth {
	return envApiKeyAuth("Mistral API key", [API_KEY_ENV_VAR]);
}

/** What a test replaces to drive the flow without a browser or a real clock. */
export interface VibeOAuthOptions {
	openBrowser?: (url: string) => void;
	sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/**
 * Browser sign-in through the Mistral console, the flow `vibe` runs when no API
 * key is configured.
 */
export function vibeOAuth(options: VibeOAuthOptions = {}): OAuthAuth {
	return {
		name: "Mistral (browser sign-in)",
		loginLabel: "Sign in with Mistral",
		async login(interaction) {
			const { apiKey } = await consoleSignIn({
				interaction,
				consoleBase: consoleBase(),
				consoleApiBase: consoleApiBase(),
				userAgent: userAgent(),
				openBrowser: options.openBrowser,
				sleep: options.sleep,
			});
			return consoleCredential(apiKey);
		},
		async refresh(credential) {
			// A console key cannot be exchanged for a new one; sign-in is the only
			// way to replace it. Returning it keeps a near-expiry cosmetic window
			// from failing a request that the key would still serve.
			if (!credential.access) throw new Error("No Mistral API key is stored; sign in again.");
			return credential;
		},
		async toAuth(credential) {
			if (!credential.access) throw new Error("No Mistral API key is stored; sign in again.");
			return { apiKey: credential.access };
		},
	};
}

/** A console-minted API key as the OAuth-shaped credential pi stores. */
export function consoleCredential(apiKey: string): OAuthCredential {
	return {
		type: "oauth",
		access: apiKey,
		// No refresh token exists; the key is both halves.
		refresh: apiKey,
		expires: Date.now() + CONSOLE_CREDENTIAL_LIFETIME_MS,
		source: CONSOLE_CREDENTIAL_SOURCE,
	};
}
