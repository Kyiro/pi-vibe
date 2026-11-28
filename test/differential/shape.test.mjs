/**
 * The header half of the differential verdict: every header name in a request
 * is compared, so one client adding a header the other does not send fails the
 * test even when it looks like a transport detail.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { describeCapture, diff } from "./shape.mjs";

const BODY = JSON.stringify({ model: "mistral-medium", messages: [{ role: "user", content: "hi" }] });

function capture(headers) {
	return describeCapture({ method: "POST", path: "/v1/chat/completions", headers, body: BODY });
}

test("a header only in pi is a difference", () => {
	const vibe = capture({ "content-type": "application/json" });
	const pi = capture({ "content-type": "application/json", "accept-language": "*" });
	assert.deepEqual(diff(vibe, pi), ["header only in pi: accept-language (*)"]);
});

test("a header only in vibe is a difference", () => {
	const vibe = capture({ "content-type": "application/json", "x-affinity": "a" });
	const pi = capture({ "content-type": "application/json" });
	assert.deepEqual(diff(vibe, pi), ["header only in vibe: x-affinity (<session>)"]);
});

test("a header value that differs is a difference", () => {
	const vibe = capture({ "accept-encoding": "gzip, deflate, br, zstd" });
	const pi = capture({ "accept-encoding": "gzip, deflate" });
	assert.deepEqual(diff(vibe, pi), [
		"header accept-encoding: gzip, deflate, br, zstd vs gzip, deflate",
	]);
});

test("masked headers still compare presence, not value", () => {
	const same = capture({ "content-length": "12", host: "127.0.0.1:1" });
	const other = capture({ "content-length": "99", host: "127.0.0.1:2" });
	assert.deepEqual(diff(same, other), []);

	const missing = capture({});
	assert.deepEqual(diff(same, missing), [
		"header only in vibe: content-length (<length>)",
		"header only in vibe: host (<host>)",
	]);
});
