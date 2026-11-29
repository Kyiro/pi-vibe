/**
 * The request-shaping rules, one test per rule a change could break.
 *
 * The differential test compares a whole request against a real `vibe`; these
 * pin the individual rules, so a failure names the rule instead of a diff.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
	DROPPED_IMAGE_TEXT,
	MAX_REQUEST_IMAGES,
	type VibeRequestContext,
	machineArch,
	platformId,
	terminalEmulator,
	vibeHeaders,
	vibeMetadata,
	vibePayload,
} from "../src/request.ts";

const VERSION = "3.1.5";
const SESSION = "0193f0c4-1a2b-7c3d-8e4f-5a6b7c8d9e0f";
const launch = { entrypoint: "programmatic", clientName: "vibe_programmatic" };
const userTurnId = `user-turn-${SESSION.replaceAll("-", "")}`;

function shaped<T = Record<string, unknown>>(payload: Record<string, unknown>, context: VibeRequestContext = {}): T {
	return vibePayload(payload, context, VERSION) as T;
}

function messageContent(message: Record<string, unknown>): unknown {
	return shaped<{ messages: Array<{ content: unknown }> }>({ messages: [message] }).messages[0]!.content;
}

test("headers carry the User-Agent, and affinity only for a session", () => {
	assert.deepEqual(vibeHeaders({ sessionId: SESSION }, "ua"), { "user-agent": "ua", "x-affinity": SESSION });
	assert.deepEqual(vibeHeaders({}, "ua"), { "user-agent": "ua" });
});

test("metadata carries Vibe's attribution, and caller metadata wins", () => {
	const metadata = vibeMetadata({ sessionId: SESSION, launch, iteration: 1, callType: "secondary_call" }, VERSION);
	assert.equal(metadata.agent_version, VERSION);
	assert.equal(metadata.client_name, "vibe_programmatic");
	assert.equal(metadata.call_source, "vibe_code");
	assert.equal(metadata.host_kind, "local");
	assert.equal(metadata.call_type, "secondary_call");
	assert.equal(metadata.message_id, `${userTurnId}-2`);
	assert.equal(vibeMetadata({ metadata: { call_type: "custom" } }, VERSION).call_type, "custom");
});

test("temperature defaults to Vibe's value, and an explicit one survives", () => {
	assert.equal(shaped({}).temperature, 1);
	assert.equal(shaped({ temperature: 0.2 }).temperature, 0.2);
});

test("max_tokens and the cache key are dropped unless max_tokens is pinned", () => {
	const dropped = shaped({ maxTokens: 32_768, promptCacheKey: SESSION });
	for (const key of ["maxTokens", "max_tokens", "promptCacheKey", "prompt_cache_key"]) {
		assert.equal(key in dropped, false, `${key} should have been dropped`);
	}
	assert.equal(shaped({ maxTokens: 1024 }, { maxTokens: 4096 }).max_tokens, 4096);
});

test("tools get parallel_tool_calls, and strict is only sent when true", () => {
	const tool = (strict: boolean) => ({ type: "function", function: { name: "bash", strict, parameters: {} } });
	const payload = shaped<{ tools: Array<{ function: Record<string, unknown> }>; parallel_tool_calls: boolean }>({
		tools: [tool(false), tool(true)],
	});
	assert.equal(payload.parallel_tool_calls, true);
	assert.deepEqual(Object.keys(payload.tools[0]!.function).sort(), ["name", "parameters"]);
	assert.equal(payload.tools[1]!.function.strict, true);
});

test("text-only content collapses to one string; any other block keeps the list", () => {
	assert.equal(
		messageContent({ role: "user", content: [{ type: "text", text: "one" }, { type: "text", text: "two" }] }),
		"one\n\ntwo",
	);
	assert.equal(messageContent({ role: "user", content: [{ type: "text", text: "only" }] }), "only");
	assert.deepEqual(
		messageContent({
			role: "user",
			content: [{ type: "text", text: "look" }, { type: "image_url", image_url: "data:image/png;base64,AAA" }],
		}),
		[{ type: "text", text: "look" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } }],
	);
	assert.ok(
		Array.isArray(
			messageContent({ role: "assistant", content: [{ type: "thinking", thinking: [{ type: "text", text: "hmm" }] }] }),
		),
	);
});

test("an assistant message that only calls tools carries content null and string arguments", () => {
	const message = shaped<{ messages: Array<Record<string, unknown>> }>({
		messages: [
			{ role: "assistant", toolCalls: [{ id: "call-1", type: "function", function: { name: "bash", arguments: {} } }] },
		],
	}).messages[0]!;
	assert.equal(message.content, null);
	assert.equal((message.toolCalls as Array<{ function: { arguments: unknown } }>)[0]!.function.arguments, "{}");
});

test("only the newest images survive; the older ones become Vibe's note", () => {
	const image = (name: string) => ({ type: "image_url", image_url: name });
	const images = Array.from({ length: MAX_REQUEST_IMAGES + 3 }, (_, index) => image(`img-${index}`));
	const blocks = shaped<{ messages: Array<{ content: Array<Record<string, unknown>> }> }>({
		messages: [{ role: "user", content: images }],
	}).messages[0]!.content;
	assert.deepEqual(
		blocks.slice(0, 3),
		Array.from({ length: 3 }, () => ({ type: "text", text: DROPPED_IMAGE_TEXT })),
	);
	assert.deepEqual(
		blocks.filter((block) => block.type === "image_url").map((block) => block.image_url),
		images.slice(3).map((block) => ({ url: block.image_url })),
	);
});

test("platform identity matches what Vibe reports", () => {
	assert.equal(platformId("win32"), "windows");
	assert.equal(machineArch("x64"), "x86_64");
	// Python's `platform.machine()` names 64-bit ARM `aarch64` on Linux and
	// `arm64` on macOS, so the platform decides.
	const arm64 = process.platform === "linux" ? "aarch64" : "arm64";
	assert.equal(machineArch("arm64"), arm64);
});

test("terminal detection follows Vibe's TERM_PROGRAM, marker, and JetBrains rules", () => {
	assert.equal(terminalEmulator({ TERM_PROGRAM: "iTerm.app" }), "iterm2");
	assert.equal(terminalEmulator({ GHOSTTY_RESOURCES_DIR: "/usr/share/ghostty" }), "ghostty");
	assert.equal(terminalEmulator({ TERMINAL_EMULATOR: "JetBrains-JediTerm" }), "jetbrains");
	assert.equal(terminalEmulator({ TERM_PROGRAM: "vscode", VSCODE_IPC_HOOK_CLI: "/run/cursor.sock" }), "cursor");
	assert.equal(terminalEmulator({ TERM_PROGRAM: "vscode", TERM_PROGRAM_VERSION: "1.99.0-insider" }), "vscode_insiders");
	assert.equal(terminalEmulator({}), "unknown");
});
