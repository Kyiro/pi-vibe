/**
 * The catalog rule: offer pi's Mistral models under this provider, unchanged.
 *
 * The point of copying the built-in catalog is that it stays complete as pi's
 * catalog grows, so these tests check the copying rather than a fixed list.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { createVibeModels, SOURCE_PROVIDER_ID } from "../src/models.ts";

const sourceModels = () => getBuiltinModels(SOURCE_PROVIDER_ID).filter((model) => model.api === "mistral-conversations");

test("every Mistral conversations model is offered, re-stamped with this provider and endpoint", () => {
	const offered = createVibeModels();
	assert.ok(offered.length > 2, "the catalog should be the provider's whole list");
	// Deep equality also proves the metadata copy: costs, context windows, and
	// the reasoning fields are carried over untouched.
	assert.deepEqual(
		offered,
		sourceModels().map((model) => ({ ...model, provider: "mistral-vibe", baseUrl: "https://api.mistral.ai" })),
	);
});

test("the configured endpoint applies to every model", () => {
	process.env.MISTRAL_VIBE_API_BASE = "https://api.eu.mistral.ai/";
	try {
		for (const model of createVibeModels()) assert.equal(model.baseUrl, "https://api.eu.mistral.ai");
	} finally {
		delete process.env.MISTRAL_VIBE_API_BASE;
	}
});

test("copying leaves pi's own catalog alone", () => {
	createVibeModels();
	assert.ok(getBuiltinModels(SOURCE_PROVIDER_ID).every((model) => model.provider === SOURCE_PROVIDER_ID));
});
