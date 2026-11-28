/**
 * Turning two captured requests into a verdict.
 *
 * The two CLIs send different conversations — different system prompts,
 * different tools — so comparing bytes would only ever say "different". What
 * must match is the *protocol*: the endpoint, the header set, the JSON shape,
 * and the literal values of the fields that are not conversation content.
 *
 * So a capture is reduced to:
 * - the header map, every name in it, with per-run values masked,
 * - the set of body paths with the kind of value each holds, where a short
 *   enum-like string keeps its literal (`role: "system"`) and free text does
 *   not (a prompt, a tool description),
 * - the literal values of a curated list of structural fields.
 *
 * Content paths are listed in `CONTENT_PATHS`: they must be present in both,
 * but their text is expected to differ.
 */

/**
 * Headers whose presence is compared but whose value cannot match across runs.
 *
 * The affinity is a different session UUID each run, the credential is the
 * test's key, the host carries the proxy's ephemeral port, and the length
 * counts a body that differs by design (the two CLIs ship different tools and
 * prompts). Every other header is compared by value, and every header name —
 * masked or not — must be present in both requests. A header one client sends
 * and the other does not is a difference, not a transport detail: it is part of
 * the fingerprint Vibe's traffic has.
 */
const MASKED_HEADERS = new Map([
	["x-affinity", "<session>"],
	["authorization", "<credential>"],
	["host", "<host>"],
	["content-length", "<length>"],
]);

/**
 * Body paths whose value is free text: present in both, equal in neither. A
 * string leaf at one of these is compared as `<string>`.
 */
const LEAF_CONTENT_PATHS = [
	"messages[].content",
	"messages[].content[].text",
	"messages[].content[].thinking[].text",
	"tools[].function.name",
	"tools[].function.description",
	"messages[].tool_calls[].id",
	"messages[].tool_calls[].function.arguments",
];

/**
 * Subtrees that are whole tool schemas. The two CLIs ship different tools, so
 * only the wrapper is compared: that a tool has `parameters` at all, and of
 * what kind.
 */
const SUBTREE_CONTENT_PATHS = ["tools[].function.parameters"];

/**
 * Structural fields compared by exact value. Content lives elsewhere; these are
 * the fields a request-shape bug would change.
 */
const EXACT_PATHS = [
	"model",
	"stream",
	"temperature",
	"top_p",
	"max_tokens",
	"parallel_tool_calls",
	"reasoning_effort",
	"prompt_mode",
	"prompt_cache_key",
	"tool_choice",
	"response_format",
	"safe_prompt",
	"random_seed",
	"presence_penalty",
	"frequency_penalty",
	"metadata.os",
	"metadata.arch",
	"metadata.os_version",
	"metadata.version",
	"metadata.call_type",
	"metadata.call_source",
	"metadata.host_kind",
];

/**
 * Fields that must be present in both but cannot match across runs: both are
 * derived from the session's own identifier.
 */
const MASKED_PATHS = new Map([
	["metadata.session_id", "<session>"],
	["metadata.message_id", "<session>"],
]);

/**
 * Reduce one capture to the comparable parts.
 *
 * Returns the method, the path, the masked header map, and a `Map` from body
 * path to the set of kinds seen there.
 */
export function describeCapture(capture) {
	const headers = {};
	const masked = [];
	for (const [name, value] of Object.entries(capture.headers)) {
		const mask = MASKED_HEADERS.get(name);
		if (mask !== undefined) masked.push(name);
		headers[name] = mask ?? value;
	}
	const paths = new Map();
	let body;
	try {
		body = JSON.parse(capture.body);
	} catch {
		body = undefined;
	}
	if (body !== undefined) walk(body, "", paths);
	return {
		method: capture.method,
		path: capture.path,
		headers,
		/** Headers whose value was replaced by a placeholder, for the report. */
		maskedHeaders: masked.sort(),
		comparables: comparables(paths, body),
	};
}

/**
 * The values the comparison is made of: exact fields with their values, and
 * every other path with its value kinds.
 */
function comparables(paths, body) {
	const values = {};
	for (const path of EXACT_PATHS) {
		values[path] = formatValues(resolveValues(body, path));
	}
	for (const [path, masked] of MASKED_PATHS) {
		const found = resolveValues(body, path);
		values[path] = found.length > 0 ? masked : "<absent>";
	}
	const shapes = {};
	for (const [path, kinds] of paths) {
		if (path in values) continue;
		if (MASKED_PATHS.has(path)) continue;
		shapes[path] = [...kinds].sort().join("|");
	}
	return { values, shapes };
}

/**
 * Collect `path -> set of kinds` for one JSON value.
 *
 * Array indices collapse to `[]`, so a path describes every element of an
 * array. A short enum-like string keeps its literal; anything that looks like
 * prose, and every content path, becomes `<string>`.
 */
function walk(value, path, paths) {
	if (path && isSubtreeContentPath(path)) {
		// A tool schema: recorded as present, not compared inside.
		add(paths, path, Array.isArray(value) ? "array" : isRecord(value) ? "object" : `<${typeof value}>`);
		return;
	}
	if (Array.isArray(value)) {
		add(paths, path, "array");
		for (const element of value) walk(element, `${path}[]`, paths);
		return;
	}
	if (value === null) {
		add(paths, path, "null");
		return;
	}
	if (typeof value === "object") {
		add(paths, path, "object");
		for (const [key, child] of Object.entries(value)) {
			walk(child, path ? `${path}.${key}` : key, paths);
		}
		return;
	}
	if (typeof value === "string") {
		add(paths, path, isLeafContentPath(path) ? "<string>" : enumLiteral(value));
		return;
	}
	if (typeof value === "number") {
		add(paths, path, "<number>");
		return;
	}
	add(paths, path, `<${typeof value}>`);
}

function add(paths, path, kind) {
	if (!path) return;
	const kinds = paths.get(path) ?? new Set();
	kinds.add(kind);
	paths.set(path, kinds);
}

/**
 * Every value at `path`, with `[]` matching each element of an array. An empty
 * result means the path is absent.
 */
function resolveValues(value, path) {
	const found = [];
	collect(value, path.split("."), 0, found);
	return found;
}

function collect(value, segments, index, found) {
	if (index === segments.length) {
		found.push(value);
		return;
	}
	const segment = segments[index];
	const arrayMatch = /^([A-Za-z0-9_]+)\[\]$/u.exec(segment);
	if (arrayMatch) {
		if (!isRecord(value)) return;
		const array = value[arrayMatch[1]];
		if (!Array.isArray(array)) return;
		for (const element of array) collect(element, segments, index + 1, found);
		return;
	}
	if (!isRecord(value) || !(segment in value)) return;
	collect(value[segment], segments, index + 1, found);
}

function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Distinct values, sorted, so array order does not decide the comparison. */
function formatValues(values) {
	if (values.length === 0) return "<absent>";
	return [...new Set(values.map((value) => JSON.stringify(value)))].sort().join(" | ");
}

/**
 * Compare header maps in both directions, so a header one client adds and the
 * other omits is reported on its own line rather than hidden among shape
 * differences.
 */
function headerDifferences(left, right) {
	const differences = [];
	for (const [name, value] of Object.entries(left)) {
		if (!(name in right)) {
			differences.push(`header only in vibe: ${name} (${value})`);
			continue;
		}
		if (right[name] !== value) differences.push(`header ${name}: ${value} vs ${right[name]}`);
	}
	for (const [name, value] of Object.entries(right)) {
		if (!(name in left)) differences.push(`header only in pi: ${name} (${value})`);
	}
	return differences;
}

function isLeafContentPath(path) {
	return LEAF_CONTENT_PATHS.includes(path);
}

function isSubtreeContentPath(path) {
	return SUBTREE_CONTENT_PATHS.includes(path);
}

/** A short, enum-shaped string is compared literally; prose is not. */
function enumLiteral(value) {
	return value.length <= 24 && /^[A-Za-z0-9_.:+/-]+$/u.test(value) ? `"${value}"` : "<string>";
}

/**
 * Differences between two described captures, as readable lines. An empty array
 * means the requests match.
 */
export function diff(left, right) {
	const differences = [];
	if (left.method !== right.method) differences.push(`method: ${left.method} vs ${right.method}`);
	if (left.path !== right.path) differences.push(`path: ${left.path} vs ${right.path}`);
	differences.push(...headerDifferences(left.headers, right.headers));

	for (const [path, value] of Object.entries(left.comparables.values)) {
		const other = right.comparables.values[path];
		if (value === other) continue;
		differences.push(`value ${path}: ${value} vs ${other}`);
	}
	for (const path of Object.keys(right.comparables.values)) {
		if (path in left.comparables.values) continue;
		differences.push(`value ${path}: <absent> vs ${right.comparables.values[path]}`);
	}

	const leftShapes = left.comparables.shapes;
	const rightShapes = right.comparables.shapes;
	for (const [path, kind] of Object.entries(leftShapes)) {
		const other = rightShapes[path];
		if (other === undefined) {
			differences.push(`shape only in vibe: ${path} (${kind})`);
			continue;
		}
		if (other !== kind) differences.push(`shape ${path}: ${kind} vs ${other}`);
	}
	for (const path of Object.keys(rightShapes)) {
		if (!(path in leftShapes)) differences.push(`shape only in pi: ${path} (${rightShapes[path]})`);
	}

	return differences.sort();
}
