/**
 * Credentials: the browser sign-in as pi's `OAuthAuth`, and the API key path.
 *
 * pi calls these the way it calls any provider's auth, so the tests drive them
 * through that interface rather than the console flow underneath it.
 */

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { CONSOLE_CREDENTIAL_SOURCE, consoleCredential, vibeApiKeyAuth, vibeOAuth } from "../src/auth.ts";
import { type MockConsole, instantSleep, interaction, mockConsole } from "./mock-console.ts";

const openServer: MockConsole[] = [];
after(async () => {
	await Promise.all(openServer.map((server) => server.close()));
	delete process.env.MISTRAL_VIBE_CONSOLE_BASE;
});

test("login stores the console's key as an OAuth credential", async () => {
	const server = await mockConsole({ polls: [{ status: "completed", exchange_token: "t" }] });
	openServer.push(server);
	process.env.MISTRAL_VIBE_CONSOLE_BASE = server.base;

	const credential = await vibeOAuth({ openBrowser: () => {}, sleep: instantSleep }).login(interaction().interaction);
	assert.equal(credential.type, "oauth");
	assert.equal(credential.access, "minted-api-key");
	assert.equal(credential.source, CONSOLE_CREDENTIAL_SOURCE);
	assert.ok(credential.expires > Date.now());
});

test("a stored key is the whole credential; an empty one is an error", async () => {
	const auth = vibeOAuth();
	const credential = consoleCredential("key-123");
	assert.deepEqual(await auth.toAuth(credential), { apiKey: "key-123" });
	// A console key has no refresh token, so refreshing returns it unchanged.
	assert.deepEqual(await auth.refresh(credential, AbortSignal.timeout(1000)), credential);

	const empty = { type: "oauth" as const, access: "", refresh: "", expires: 0 };
	await assert.rejects(auth.toAuth(empty), /sign in again/u);
	await assert.rejects(auth.refresh(empty, AbortSignal.timeout(1000)), /sign in again/u);
});

test("the API key method prefers a stored key, then MISTRAL_API_KEY, then nothing", async () => {
	const auth = vibeApiKeyAuth();
	const resolve = (credential: { type: "api_key"; key: string } | undefined, values: Record<string, string>) =>
		auth.resolve({
			ctx: { env: async (name: string) => values[name], fileExists: async () => false },
			credential,
			signal: AbortSignal.timeout(1000),
		});

	const stored = await resolve({ type: "api_key", key: "stored-key" }, { MISTRAL_API_KEY: "env-key" });
	assert.equal(stored?.auth.apiKey, "stored-key");

	const fromEnv = await resolve(undefined, { MISTRAL_API_KEY: "env-key" });
	assert.equal(fromEnv?.auth.apiKey, "env-key");
	assert.equal(fromEnv?.source, "MISTRAL_API_KEY");

	assert.equal(await resolve(undefined, {}), undefined);
});
