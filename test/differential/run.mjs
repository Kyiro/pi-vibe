/**
 * The differential test: run `vibe` and `pi` against one capture proxy, then
 * compare the requests they send.
 *
 * Both CLIs are pointed at the proxy through their own configuration, given the
 * same API key and the same prompt, and answered from a canned stream. The test
 * compares the first `/v1/chat/completions` request each one sends, using the
 * protocol-level comparison in `shape.mjs`.
 *
 * Usage:
 *   node test/differential/run.mjs            # both CLIs, compare, exit code
 *   node test/differential/run.mjs --only=vibe # capture one side and stop
 *   VIBE_BIN=/path/to/vibe node test/differential/run.mjs
 *
 * Raw captures are written to `test/differential/.capture/` on failure.
 */

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startCaptureProxy } from "./proxy.mjs";
import { describeCapture, diff } from "./shape.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const extensionEntry = resolve(here, "../../src/index.ts");
const captureDir = resolve(here, ".capture");

/**
 * The same prompt for both, so nothing about the task differs. Content is never
 * compared, so what it says matters only in that it makes each CLI take the same
 * number of steps.
 */
function probePrompt(chosen) {
	return chosen === "tool"
		? "Run the shell command echo vibe-differential with your bash tool, then report the output."
		: "Reply with the single word ok.";
}

/**
 * The model both CLIs ask for. It is deliberately a small one: the proxy answers
 * from a canned stream, so no tokens are spent, and a cheap id keeps a run that
 * ever does reach the real API from costing anything.
 */
const MODEL = "deepseek-v4-1-flash-1017";

const API_KEY = "differential-test-key";
const TIMEOUT_MS = 180_000;

const only = process.argv.find((argument) => argument.startsWith("--only="))?.split("=")[1];

/**
 * `text` is one plain turn: headers, endpoint, and the top-level body fields.
 * `tool` is a tool round-trip: the second request carries an assistant tool
 * call and a tool result, which is where the two wire formats differ most.
 */
const scenario = process.argv.find((argument) => argument.startsWith("--scenario="))?.split("=")[1] ?? "text";
/** In a tool scenario the request to compare is the one after the tool ran. */
const requestIndex = scenario === "tool" ? 1 : 0;

const proxy = await startCaptureProxy({ scenario });
const workdir = mkdtempSync(join(tmpdir(), "vibe-differential-"));
const runs = {};

try {
	if (only !== "pi") {
		runs.vibe = await runVibe(proxy.baseUrl, workdir);
		console.log(`vibe: exit ${runs.vibe.code}, ${runs.vibe.chatRequests.length} chat request(s)`);
		if (runs.vibe.code !== 0) console.log(indent(runs.vibe.stderr.trim() || runs.vibe.stdout.trim()));
	}
	if (only !== "vibe") {
		runs.pi = await runPi(proxy.baseUrl, workdir);
		console.log(`pi:   exit ${runs.pi.code}, ${runs.pi.chatRequests.length} chat request(s)`);
		if (runs.pi.code !== 0) console.log(indent(runs.pi.stderr.trim() || runs.pi.stdout.trim()));
	}
} finally {
	await proxy.close();
}

if (only) {
	dumpCaptures(proxy);
	process.exit(0);
}

const vibe = describeRequest("vibe");
const pi = describeRequest("pi");
const differences = diff(vibe, pi);

if (differences.length === 0) {
	console.log(`\nthe two requests are identical: same ${vibe.method} ${vibe.path}, the same header names,`);
	console.log("the same header values wherever they are not per-run, the same body shape, and the same");
	console.log(`values wherever the two CLIs do not carry different content. masked headers: ${maskedHeaders(vibe, pi)}`);
	process.exit(0);
}

console.log(`\n${differences.length} difference(s):`);
for (const line of differences) console.log(`  ${line}`);
console.log(`\nmasked headers: ${maskedHeaders(vibe, pi)}`);
dumpCaptures(proxy);
process.exit(1);

function describeRequest(name) {
	const requests = runs[name]?.chatRequests ?? [];
	const request = requests[requestIndex];
	if (!request) {
		dumpCaptures(proxy);
		throw new Error(
			`${name} sent ${requests.length} chat request(s), expected at least ${requestIndex + 1}; see test/differential/.capture`,
		);
	}
	return describeCapture(request);
}

/** Vibe, with an isolated home whose only provider points at the proxy. */
async function runVibe(baseUrl, cwd) {
	const mark = proxy.mark();
	const home = join(cwd, "vibe-home");
	mkdirSync(home, { recursive: true });
	// `-p` reads the prompt from the argument, so the run needs no terminal, and
	// every networked feature the comparison does not cover is off.
	writeFileSync(join(home, "config.toml"), vibeConfig(baseUrl));
	const { code, stdout, stderr } = await execute(
		process.env.VIBE_BIN ?? "vibe",
		["-p", probePrompt(scenario), "--output", "text", "--max-turns", "4", ...(scenario === "tool" ? ["--auto-approve"] : [])],
		{ cwd: join(cwd, "work"), env: { VIBE_HOME: home, MISTRAL_API_KEY: API_KEY } },
	);
	const chatRequests = proxy.since(mark);
	return { code, stdout, stderr, chatRequests };
}

/**
 * pi, with an isolated agent dir and only this extension loaded, so the
 * comparison cannot pick up another extension's provider or headers.
 */
async function runPi(baseUrl, cwd) {
	const mark = proxy.mark();
	const agentDir = join(cwd, "pi-agent");
	mkdirSync(agentDir, { recursive: true });
	const { code, stdout, stderr } = await execute(
		process.env.PI_BIN ?? "pi",
		[
			"-p",
			probePrompt(scenario),
			"--provider",
			"mistral-vibe",
			"--model",
			`mistral-vibe/${MODEL}`,
			"--no-extensions",
			"-e",
			extensionEntry,
			"--no-mcp",
			"--no-skills",
			"--no-prompt-templates",
			"--no-themes",
			"--no-context-files",
			"--thinking",
			"high",
			"--no-session",
			"--agent-dir",
			agentDir,
		],
		{ cwd: join(cwd, "work"), env: { MISTRAL_API_KEY: API_KEY, MISTRAL_VIBE_API_BASE: baseUrl } },
	);
	const chatRequests = proxy.since(mark);
	return { code, stdout, stderr, chatRequests };
}

function vibeConfig(baseUrl) {
	const provider = [
		"[[providers]]",
		'name = "mistral"',
		`api_base = "${baseUrl}/v1"`,
		'api_key_env_var = "MISTRAL_API_KEY"',
		'backend = "mistral"',
		`browser_auth_base_url = "${baseUrl}"`,
		`browser_auth_api_base_url = "${baseUrl}/api"`,
	];
	const settings = [
		"enable_telemetry = false",
		"enable_update_checks = false",
		"enable_model_catalog = false",
		"enable_auto_update = false",
		"enable_connectors = false",
		"enable_mcp = false",
		"enable_notifications = false",
		"keep_awake = false",
		"enable_pr_monitoring = false",
		`active_model = "${MODEL}"`,
		"",
		"[[models]]",
		`name = "${MODEL}"`,
		'provider = "mistral"',
		`alias = "${MODEL}"`,
		`display_name = "${MODEL}"`,
		"temperature = 1.0",
		'thinking = "high"',
		"max_context_length = 131072",
	];
	return `${[...settings, "", ...provider].join("\n")}\n`;
}

/** Run a CLI with a deadline, returning its output rather than throwing. */
async function execute(file, args, { cwd, env }) {
	mkdirSync(cwd, { recursive: true });
	return await new Promise((resolve) => {
		// stdin is closed on purpose: a CLI that drains it would otherwise wait
		// forever on a pipe this test never writes to.
		const child = spawn(file, args, {
			cwd,
			env: { ...process.env, ...env },
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8").on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr.setEncoding("utf8").on("data", (chunk) => {
			stderr += chunk;
		});
		const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT_MS);
		child.on("error", (error) => {
			clearTimeout(timer);
			resolve({ code: 1, stdout, stderr: `${stderr}\n${error.message}` });
		});
		child.on("close", (code, signal) => {
			clearTimeout(timer);
			resolve({ code: code ?? (signal ? 1 : 0), stdout, stderr });
		});
	});
}

function dumpCaptures(captureProxy) {
	mkdirSync(captureDir, { recursive: true });
	captureProxy.save(join(captureDir, "captures.json"));
	console.log(`\nraw captures: ${join(captureDir, "captures.json")}`);
}

/** The headers that were masked, so the comparison stays visible. */
function maskedHeaders(left, right) {
	return [...new Set([...left.maskedHeaders, ...right.maskedHeaders])].join(", ");
}

function indent(text) {
	return text
		.split("\n")
		.map((line) => `  ${line}`)
		.join("\n");
}
