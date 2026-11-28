/**
 * The `mistral-vibe` provider: Mistral's chat API, requested the way the Vibe
 * CLI requests it.
 *
 * pi-ai already implements this endpoint — the `mistral-conversations` API
 * handles the wire format, SSE parsing, tool calls, usage, and cancellation. So
 * this module delegates streaming to it and changes only what Vibe changes: the
 * headers and a handful of body fields, applied through `onPayload` before the
 * request goes out. Anything else that differed would be a bug, and the
 * differential test in `test/differential` exists to keep that true.
 */

import type { Api, Model, ProviderStreams, SimpleStreamOptions, StreamOptions } from "@earendil-works/pi-ai";
import { createProvider, mistralConversationsApi, type Provider } from "@earendil-works/pi-ai/compat";
import { vibeApiKeyAuth, vibeOAuth } from "./auth.ts";
import { apiBase, configuredMaxTokens, PROVIDER_ID, PROVIDER_NAME, userAgent, vibeVersion } from "./config.ts";
import { vibeFetch } from "./fetch.ts";
import { createVibeModels } from "./models.ts";
import { vibeHeaders, vibePayload, type VibeRequestContext } from "./request.ts";
import { callTypeFor, launchIdentity, nextIteration } from "./runtime.ts";

/** The provider, ready for `pi.registerProvider()`. */
export function mistralVibeProvider(): Provider<"mistral-conversations"> {
	return createProvider({
		id: PROVIDER_ID,
		name: PROVIDER_NAME,
		baseUrl: apiBase(),
		auth: { apiKey: vibeApiKeyAuth(), oauth: vibeOAuth() },
		models: createVibeModels(),
		api: vibeStreams(),
	});
}

/**
 * The `mistral-conversations` implementation with Vibe's request shape applied.
 *
 * `stream` and `streamSimple` both get the treatment: pi reaches the first for
 * provider-specific options and the second for ordinary turns, and a request
 * that differed between them would not be Vibe's.
 */
export function vibeStreams(): ProviderStreams {
	const api = mistralConversationsApi();
	return {
		stream(model, context, options) {
			return api.stream(model, context, withVibeRequest(options));
		},
		streamSimple(model, context, options) {
			return api.streamSimple(model, context, withVibeRequest(options));
		},
	};
}

/**
 * Add Vibe's headers and payload shaping to one request, composing with any
 * `onPayload` hook an extension or the caller already installed rather than
 * replacing it.
 *
 * The fetch is replaced, not wrapped: undici adds headers Vibe never sends, so
 * a request that reached the API through it would not be Vibe's request.
 */
function withVibeRequest<TOptions extends StreamOptions | SimpleStreamOptions>(
	options: TOptions | undefined,
): TOptions {
	const iteration = nextIteration();
	const context: VibeRequestContext = {
		sessionId: options?.sessionId,
		metadata: options?.metadata,
		maxTokens: configuredMaxTokens(),
		launch: launchIdentity(),
		iteration,
		callType: callTypeFor(iteration),
	};
	const callerPayload = options?.onPayload;
	const version = vibeVersion();
	return {
		...options,
		fetch: vibeFetch,
		headers: { ...options?.headers, ...vibeHeaders(context, userAgent()) },
		onPayload: async (payload: unknown, model: Model<Api>) => {
			// The caller's hook runs first, so an extension that rewrites the
			// payload still sees a payload it wrote; Vibe's shaping then applies
			// on top of whatever it produced.
			const replaced = await callerPayload?.(payload, model);
			return vibePayload(replaced ?? payload, context, version);
		},
	} as TOptions;
}
