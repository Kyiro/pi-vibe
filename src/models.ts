/**
 * The model catalog: the one pi ships for Mistral, offered under this provider.
 *
 * Vibe runs against Mistral's own API, so the models it can drive are the ones
 * pi already lists for `mistral`. Copying that catalog rather than writing ids
 * by hand keeps the two in step as pi's catalog grows, and inherits metadata
 * that would be tedious and error-prone to reproduce: prices, context windows,
 * image input, and the `thinkingLevelMap` that decides the `reasoning_effort`
 * value each model accepts.
 *
 * Every entry is re-stamped with this provider's id and endpoint; nothing else
 * changes. To add a model pi does not list, use `models.json`, which pi composes
 * over a registered provider.
 */

import type { Model } from "@earendil-works/pi-ai";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { apiBase, PROVIDER_ID } from "./config.ts";

/** The provider whose catalog Vibe mirrors. */
export const SOURCE_PROVIDER_ID = "mistral";

/**
 * Vibe's models, ready for `pi.registerProvider()`: pi's Mistral catalog with
 * this provider's id and the configured endpoint.
 */
export function createVibeModels(): Model<"mistral-conversations">[] {
	const baseUrl = apiBase();
	return getBuiltinModels(SOURCE_PROVIDER_ID)
		.filter((model): model is Model<"mistral-conversations"> => model.api === "mistral-conversations")
		.map((model) => ({
			...model,
			provider: PROVIDER_ID,
			baseUrl,
		}));
}
