/**
 * The OAuth login, driven through pi's own provider registry.
 *
 * The unit tests cover the flow in isolation; this loads the extension the way
 * pi loads it, signs in through `modelRegistry.login()`, and checks what pi then
 * resolves for a request. That is the wiring `/login` uses, without needing a
 * terminal.
 *
 * Usage: node test/differential/login.mjs
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";
import { mockConsole } from "../mock-console.ts";

const here = dirname(fileURLToPath(import.meta.url));
const extensionEntry = resolve(here, "../../src/index.ts");
const MINTED_KEY = "console-minted-key";

const console_ = await mockConsole({
	polls: [{ status: "pending" }, { status: "completed", exchange_token: "exchange-token" }],
	exchangePayload: { api_key: MINTED_KEY },
});

process.env.MISTRAL_VIBE_CONSOLE_BASE = console_.base;
// No browser window during a test run; pi's printed URL is enough for a human.
process.env.MISTRAL_VIBE_NO_BROWSER = "1";
process.env.MISTRAL_API_KEY = "";

const agentDir = mkdtempSync(join(tmpdir(), "vibe-login-"));
const resourceLoader = new DefaultResourceLoader({
	cwd: agentDir,
	agentDir,
	additionalExtensionPaths: [extensionEntry],
});
await resourceLoader.reload();

const { session } = await createAgentSession({
	resourceLoader,
	sessionManager: SessionManager.inMemory(),
});

try {
	const provider = session.modelRuntime.getProvider("mistral-vibe");
	failUnless(provider, "the extension did not register the mistral-vibe provider");
	failUnless(provider.auth.oauth, "the provider offers no OAuth login");
	failUnless(provider.auth.apiKey?.login, "the provider offers no API key login");

	const events = [];
	const credential = await session.modelRuntime.login("mistral-vibe", "oauth", {
		signal: AbortSignal.timeout(60_000),
		prompt: async () => "",
		notify: (event) => events.push(event),
	});
	failUnless(credential.type === "oauth", `login stored a ${credential.type} credential instead of OAuth`);
	failUnless(credential.access === MINTED_KEY, `login stored ${JSON.stringify(credential.access)}`);
	console.log("login stored the console's key as an OAuth credential");

	const announced = events.filter((event) => event.type === "auth_url");
	failUnless(announced.length === 1, `login announced ${announced.length} sign-in URLs`);
	console.log("login announced the console's sign-in URL to the client");

	const resolved = await session.modelRuntime.getAuth("mistral-vibe");
	failUnless(resolved?.auth.apiKey === MINTED_KEY, "getAuth did not resolve the stored key");
	console.log(`getAuth resolved the key (source: ${resolved.source})`);

	const sent = await session.modelRuntime
		.getProvider("mistral-vibe")
		.auth.oauth.toAuth(credential);
	failUnless(sent.apiKey === MINTED_KEY, "toAuth did not derive the key");
	console.log("toAuth derives the key the request carries");

	await session.modelRuntime.logout("mistral-vibe");
	const after = await session.modelRuntime.getAuth("mistral-vibe");
	failUnless(after === undefined, "logout left a credential behind");
	console.log("logout removed the credential");
} finally {
	session.dispose();
	await console_.close();
}

function failUnless(condition, message) {
	if (condition) return;
	console.log(`FAILED: ${message}`);
	process.exit(1);
}
