/**
 * `mistral-vibe`: Mistral's API through the requests the Vibe CLI makes.
 *
 * Load with `pi -e ./src/index.ts`, or install it as a package so pi discovers
 * it at startup. After that the provider appears in `/login` and `/model`.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { mistralVibeProvider } from "./provider.ts";
import { beginTurn, recordMode } from "./runtime.ts";

export default function mistralVibe(pi: ExtensionAPI): void {
	// Vibe stamps every request with how its client was launched, so the
	// provider needs pi's mode before the first request goes out.
	pi.on("session_start", (_event, ctx: ExtensionContext) => {
		recordMode(ctx.mode);
	});
	// A new user prompt starts a new turn, and Vibe numbers requests from there.
	pi.on("before_agent_start", () => {
		beginTurn();
	});
	pi.registerProvider(mistralVibeProvider());
}
