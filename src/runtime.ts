/**
 * What pi can tell a provider about the session it is serving.
 *
 * Vibe puts its launch context in every request's `metadata`, so a request that
 * matches Vibe's needs the same two facts pi knows: how the agent was launched
 * (its `mode`) and where the request sits in the session (for `message_id`).
 * Both are collected from extension events and read when a request is shaped.
 */

/**
 * pi's run modes, as `ExtensionContext.mode` reports them. Declared here because
 * the package does not re-export the type from its entry point.
 */
export type ExtensionMode = "tui" | "rpc" | "json" | "print";

/** Vibe's `AgentEntrypoint`; `unknown` is never sent. */
type AgentEntrypoint = "cli" | "acp" | "desktop" | "programmatic";

interface LaunchIdentity {
	entrypoint: AgentEntrypoint;
	/** The `client_name` Vibe's own client of that kind reports. */
	clientName: string;
}

/**
 * pi's run modes mapped to the identity Vibe's equivalent entrypoint reports:
 * the interactive CLI sends `vibe_rs`/`cli`, the headless one
 * `vibe_programmatic`/`programmatic`, and the RPC server the ACP client's.
 */
const LAUNCH_IDENTITIES: Record<ExtensionMode, LaunchIdentity> = {
	tui: { entrypoint: "cli", clientName: "vibe_rs" },
	print: { entrypoint: "programmatic", clientName: "vibe_programmatic" },
	json: { entrypoint: "programmatic", clientName: "vibe_programmatic" },
	rpc: { entrypoint: "acp", clientName: "vibe_acp" },
};

let identity: LaunchIdentity = LAUNCH_IDENTITIES.tui;

/** Requests made in the current turn; Vibe numbers them from zero. */
let iteration = 0;

/** Record how this session was launched. Called on session start. */
export function recordMode(mode: ExtensionMode | undefined): void {
	identity = (mode && LAUNCH_IDENTITIES[mode]) || LAUNCH_IDENTITIES.tui;
	iteration = 0;
}

/** Start of a new turn: Vibe's first request of a turn is the `main_call`. */
export function beginTurn(): void {
	iteration = 0;
}

/** How this session was launched, as Vibe describes it. */
export function launchIdentity(): LaunchIdentity {
	return identity;
}

/** Claim this request's zero-based iteration within the turn. */
export function nextIteration(): number {
	const claimed = iteration;
	iteration += 1;
	return claimed;
}

/**
 * Vibe's `request_call_type()`: the first request of a turn is the `main_call`,
 * and every follow-up — a tool-driven iteration, a compaction — is a
 * `secondary_call`.
 */
export function callTypeFor(requestIteration: number): "main_call" | "secondary_call" {
	return requestIteration === 0 ? "main_call" : "secondary_call";
}
