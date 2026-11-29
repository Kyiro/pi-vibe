/**
 * Shaping one request into the request Vibe would have sent.
 *
 * pi-ai's `mistral-conversations` implementation already produces Vibe's
 * endpoint, payload fields, and SSE parsing. What it does not do is Vibe's house
 * style, which lives in the headers, a handful of body fields, and the shape of
 * a content block. All of it is applied here, as pure functions over the payload
 * pi-ai is about to send, so it can be tested without a network or a model.
 *
 * Every rule in this file cites the Vibe source it mirrors, and
 * `test/differential` checks the result against a real `vibe` binary.
 */

import { readFileSync } from "node:fs";
import { release as osRelease } from "node:os";
import { DEFAULT_TEMPERATURE } from "./config.ts";

/**
 * The Mistral API rejects a request carrying more images than the model allows,
 * and its model cards do not publish that number (8 on some models), so Vibe
 * keeps at most this many and replaces the rest with a note.
 */
export const MAX_REQUEST_IMAGES = 8;

/** The note Vibe puts where it dropped an image (`_DROPPED_IMAGE_TEXT`). */
export const DROPPED_IMAGE_TEXT = `[Image removed: only the ${MAX_REQUEST_IMAGES} most recent images are sent]`;

/** What a shaped request needs to know about the turn it belongs to. */
export interface VibeRequestContext {
	/** The session the request belongs to; Vibe's `x-affinity` and `session_id`. */
	sessionId?: string;
	/** Caller metadata, merged over Vibe's attribution fields. */
	metadata?: Record<string, unknown>;
	/** Sampling temperature to use when the caller expressed no preference. */
	temperature?: number;
	/**
	 * The `max_tokens` to send. Vibe sends the field only when its config pins
	 * `agent_max_output_tokens`, so leaving this undefined drops it.
	 */
	maxTokens?: number;
	/** Vibe's `agent_entrypoint` and `client_name` for this launch. */
	launch?: { entrypoint: string; clientName: string };
	/** This request's zero-based iteration within the turn. */
	iteration?: number;
	/** Vibe's `call_type` for this request. */
	callType?: string;
}

/**
 * The headers Vibe adds to every provider request: its `User-Agent`, and the
 * session affinity that lets Mistral route a conversation to one cache
 * (`with_user_agent` and `request_headers()` in the harness adapter).
 */
export function vibeHeaders(context: VibeRequestContext, userAgent: string): Record<string, string> {
	const headers: Record<string, string> = { "user-agent": userAgent };
	if (context.sessionId) headers["x-affinity"] = context.sessionId;
	return headers;
}

/**
 * Vibe's `metadata` body field: the attribution Mistral records for a
 * completion, sent on every request rather than tracked out of band.
 *
 * The field set and order follow Vibe's `TelemetryRequestMetadata`, which
 * serializes with `exclude_none` — so a field Vibe cannot fill is omitted
 * rather than sent empty.
 */
export function vibeMetadata(context: VibeRequestContext, version: string): Record<string, unknown> {
	const metadata: Record<string, unknown> = {};
	if (context.launch) {
		metadata.agent_entrypoint = context.launch.entrypoint;
		metadata.agent_version = version;
		metadata.client_name = context.launch.clientName;
		metadata.client_version = version;
	}
	metadata.os = platformId();
	metadata.arch = machineArch();
	const osVersion = platformVersion();
	if (osVersion) metadata.os_version = osVersion;
	metadata.version = version;
	metadata.terminal_emulator = terminalEmulator();
	if (context.sessionId) metadata.session_id = context.sessionId;
	// `main_call` is the agent turn; Vibe's other call types are the secondary
	// completions (titles, approvals) this provider never makes.
	metadata.call_type = context.callType ?? "main_call";
	metadata.call_source = "vibe_code";
	metadata.host_kind = "local";
	if (context.sessionId) {
		metadata.message_id = `user-turn-${context.sessionId.replace(/-/gu, "")}-${(context.iteration ?? 0) + 1}`;
	}
	return { ...metadata, ...context.metadata };
}

/**
 * The payload Vibe would send, given the payload pi-ai built.
 *
 * Changes, each one a difference a capture of Vibe's traffic showed:
 * - `metadata` is added, and `parallel_tool_calls` whenever tools are present.
 * - `temperature` defaults to the model's configured value, which Vibe always
 *   sends.
 * - `max_tokens` is dropped unless the operator pinned one, because Vibe sends
 *   the field only for a pinned `agent_max_output_tokens`.
 * - the prompt-cache key is dropped: Vibe routes prompt caching with
 *   `x-affinity` and sends no cache key.
 * - a content block list that holds only text collapses to one string, joined
 *   with blank lines, which is Vibe's `_content()`.
 * - tool-call arguments are always a JSON string, and an assistant message that
 *   only calls tools carries `content: null`.
 * - image blocks use the `{"url": ...}` form Vibe sends.
 * - at most `MAX_REQUEST_IMAGES` images survive, newest first.
 *
 * pi-ai builds its payload with camelCase keys and rewrites them to snake_case
 * on the way out, so the shaping handles both spellings of every key it touches.
 * `test/differential` is the authority on all of this: it compares the result
 * against a real `vibe` binary rather than against these comments.
 */
export function vibePayload(payload: unknown, context: VibeRequestContext, version: string): unknown {
	if (!isRecord(payload)) return payload;
	const shaped: Record<string, unknown> = { ...payload };

	if (context.maxTokens === undefined) {
		delete shaped.max_tokens;
		delete shaped.maxTokens;
	} else {
		shaped.max_tokens = context.maxTokens;
	}

	// Vibe's request_headers() carries affinity as a header, never as a body key.
	delete shaped.prompt_cache_key;
	delete shaped.promptCacheKey;

	if (shaped.temperature === undefined) shaped.temperature = context.temperature ?? DEFAULT_TEMPERATURE;
	if (Array.isArray(shaped.tools)) {
		const tools = (shaped.tools as unknown[]).map(shapeTool);
		shaped.tools = tools;
		if (tools.length > 0) shaped.parallel_tool_calls = true;
	}
	shaped.metadata = vibeMetadata(context, version);

	if (Array.isArray(shaped.messages)) shaped.messages = capImages(shaped.messages.map(shapeMessage));
	return shaped;
}

/**
 * One tool definition in Vibe's shape.
 *
 * pi-ai always states `strict`, and states it `false` unless a model opts into
 * schema-constrained tools. Vibe never sends the field, so a `false` is dropped;
 * a `true` — which only appears when the operator asked for strict tools — is
 * kept, because dropping it would silently weaken the request.
 */
function shapeTool(tool: unknown): unknown {
	if (!isRecord(tool) || !isRecord(tool.function)) return tool;
	if (tool.function.strict !== false) return tool;
	const { strict: _strict, ...functionWithoutStrict } = tool.function;
	return { ...tool, function: functionWithoutStrict };
}

/** One message in Vibe's shape. */
function shapeMessage(message: unknown): unknown {
	if (!isRecord(message)) return message;
	const shaped: Record<string, unknown> = { ...message };

	// pi-ai's payload spells these keys camelCase and renames them on the way
	// out, so shaping has to work on whichever spelling it is handed.
	const toolCallsKey = Array.isArray(shaped.tool_calls) ? "tool_calls" : Array.isArray(shaped.toolCalls) ? "toolCalls" : undefined;
	if (toolCallsKey) {
		shaped[toolCallsKey] = (shaped[toolCallsKey] as unknown[]).map((call) => {
			if (!isRecord(call)) return call;
			const shapedCall: Record<string, unknown> = { ...call };
			const fn = shapedCall.function;
			if (isRecord(fn) && typeof fn.arguments !== "string") {
				// Vibe serializes arguments with `tool_call_wire_arguments`.
				shapedCall.function = { ...fn, arguments: JSON.stringify(fn.arguments ?? {}) };
			}
			return shapedCall;
		});
	}

	if (Array.isArray(shaped.content)) shaped.content = shapeContent(shaped.content);

	// Vibe's `_content(message.content) or None`: an assistant message that only
	// calls tools carries `content: null`, not an empty string and not nothing.
	const callsTools = Array.isArray(shaped.tool_calls) || Array.isArray(shaped.toolCalls);
	if (shaped.role === "assistant" && callsTools && !shaped.content) shaped.content = null;
	return shaped;
}

/**
 * Vibe's `_content()`: a message whose blocks are all text carries the joined
 * text as a plain string. Anything else — an image, reasoning — keeps the block
 * list, because that is what Vibe sends for those messages too.
 */
function shapeContent(content: unknown[]): unknown {
	const blocks = content.map(shapeChunk);
	if (blocks.some((block) => !isTextBlock(block))) return blocks;
	return blocks.map((block) => (block as { text: string }).text).join("\n\n");
}

/** One content block in Vibe's shape. */
function shapeChunk(chunk: unknown): unknown {
	if (!isRecord(chunk) || chunk.type !== "image_url") return chunk;
	const url = chunk.image_url;
	// Vibe sends the object form, which is also what the OpenAI-compatible
	// schema specifies; pi-ai's wire form for this block is the bare string.
	if (typeof url === "string") return { ...chunk, image_url: { url } };
	return chunk;
}

function isTextBlock(block: unknown): boolean {
	return isRecord(block) && block.type === "text" && typeof block.text === "string";
}

/**
 * Keep the `MAX_REQUEST_IMAGES` most recent images and replace every earlier
 * one with `DROPPED_IMAGE_TEXT`, in place — Vibe's `_keep_recent_images`.
 */
function capImages(messages: unknown[]): unknown[] {
	let kept = 0;
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (!isRecord(message) || !Array.isArray(message.content)) continue;
		const content = message.content as unknown[];
		for (let chunkIndex = content.length - 1; chunkIndex >= 0; chunkIndex--) {
			const chunk = content[chunkIndex];
			if (!isRecord(chunk) || chunk.type !== "image_url") continue;
			if (kept < MAX_REQUEST_IMAGES) {
				kept++;
				continue;
			}
			content[chunkIndex] = { type: "text", text: DROPPED_IMAGE_TEXT };
		}
	}
	return messages;
}

/** Vibe's `get_platform_id()`: `win32` becomes `windows`, the rest pass through. */
export function platformId(platform: string = process.platform): string {
	return PLATFORM_IDS[platform] ?? platform;
}

/**
 * Vibe's `platform.machine().lower()`, spelled the way Python spells it.
 *
 * Python reports `aarch64` for arm64 on Linux and `arm64` on macOS, while Node
 * says `arm64` on both, so the platform decides.
 */
export function machineArch(arch: string = process.arch): string {
	const table = process.platform === "linux" ? LINUX_MACHINE_ARCHES : MACHINE_ARCHES;
	return table[arch] ?? arch;
}

/**
 * Vibe's `get_platform_version()`: the distribution's `VERSION_ID` on Linux,
 * the kernel release elsewhere. `undefined` when nothing can be read, which
 * drops the field rather than sending an empty one.
 */
export function platformVersion(): string | undefined {
	if (process.platform === "linux") {
		const fromRelease = linuxVersionId() ?? undefined;
		if (fromRelease) return fromRelease;
	}
	return osRelease() || undefined;
}

/**
 * Vibe's `terminal_detect::detect()`: `TERM_PROGRAM` first, then the markers
 * terminals leave behind, then `unknown`.
 */
export function terminalEmulator(env: NodeJS.ProcessEnv = process.env): string {
	const termProgram = (env.TERM_PROGRAM ?? "").toLowerCase();
	if (termProgram === "vscode") {
		return isCursor(env) ? "cursor" : (env.TERM_PROGRAM_VERSION ?? "").toLowerCase().endsWith("-insider") ? "vscode_insiders" : "vscode";
	}
	const fromProgram = TERM_PROGRAMS[termProgram];
	if (fromProgram) return fromProgram;
	for (const [name, terminal] of Object.entries(TERMINAL_MARKERS)) {
		if (env[name]) return terminal;
	}
	if ((env.TERMINAL_EMULATOR ?? "").toLowerCase().includes("jetbrains")) return "jetbrains";
	return "unknown";
}

const PLATFORM_IDS: Record<string, string> = {
	win32: "windows",
	darwin: "darwin",
	linux: "linux",
	freebsd: "freebsd",
	openbsd: "openbsd",
	netbsd: "netbsd",
};

const MACHINE_ARCHES: Record<string, string> = {
	x64: "x86_64",
	ia32: "i686",
	arm: "armv7l",
	arm64: "arm64",
};

// Linux's `uname -m` calls 64-bit ARM `aarch64`, and that is what Vibe sends.
const LINUX_MACHINE_ARCHES: Record<string, string> = {
	...MACHINE_ARCHES,
	arm64: "aarch64",
};

const TERM_PROGRAMS: Record<string, string> = {
	apple_terminal: "apple_terminal",
	"iterm.app": "iterm2",
	wezterm: "wezterm",
	ghostty: "ghostty",
	alacritty: "alacritty",
	kitty: "kitty",
	hyper: "hyper",
};

const TERMINAL_MARKERS: Record<string, string> = {
	WEZTERM_PANE: "wezterm",
	GHOSTTY_RESOURCES_DIR: "ghostty",
	KITTY_WINDOW_ID: "kitty",
	ALACRITTY_SOCKET: "alacritty",
	ALACRITTY_LOG: "alacritty",
	WT_SESSION: "windows_terminal",
	WT_PROFILE_ID: "windows_terminal",
};

const CURSOR_MARKERS = ["VSCODE_GIT_ASKPASS_NODE", "VSCODE_GIT_ASKPASS_MAIN", "VSCODE_IPC_HOOK_CLI", "VSCODE_NLS_CONFIG"];

function isCursor(env: NodeJS.ProcessEnv): boolean {
	return CURSOR_MARKERS.some((name) => (env[name] ?? "").toLowerCase().includes("cursor"));
}

let linuxVersion: string | null | undefined;

/** `/etc/os-release`'s `VERSION_ID`, read once. */
function linuxVersionId(): string | null {
	if (linuxVersion !== undefined) return linuxVersion;
	linuxVersion = null;
	try {
		const release = readFileSync("/etc/os-release", "utf8");
		const field = /^VERSION_ID="?([^"\n]+)"?$/mu.exec(release) ?? /^VERSION="?([^"\n]+)"?$/mu.exec(release);
		linuxVersion = field?.[1]?.trim() ?? null;
	} catch {
		linuxVersion = null;
	}
	return linuxVersion;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
