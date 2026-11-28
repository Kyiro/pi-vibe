/**
 * The HTTP client behind `mistral-vibe` requests.
 *
 * Node's global `fetch` is undici, which adds `accept-language: *` and
 * `sec-fetch-mode: cors` to every request with no way to suppress them, and an
 * `accept-encoding` narrower than Vibe's. Vibe's Python client sends neither of
 * the first two and advertises four encodings, so a request that went through
 * undici would carry headers Vibe's never does. `test/differential` compares
 * header names literally: a fingerprint with extra headers in it is a different
 * fingerprint.
 *
 * So this is the part of `fetch` pi-ai uses, on top of `node:http`, where the
 * header list is exactly the one it was handed plus Vibe's encoding. The
 * response body is decoded, because the client, not the server, asked for it.
 */

import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import {
	createBrotliDecompress,
	createGunzip,
	createInflate,
	createZstdDecompress,
} from "node:zlib";
import type { FetchFunction } from "@earendil-works/pi-ai";

/**
 * httpx's default `Accept-Encoding` with its brotli and zstd extras installed,
 * which is what the Vibe CLI sends. The string is part of the request the
 * differential test compares, so it is written out rather than derived from
 * what this Node happens to support; the response is decoded to match.
 */
const ACCEPT_ENCODING = "gzip, deflate, br, zstd";

/** A `fetch` that sends the headers Vibe sends, no more and no fewer. */
export const vibeFetch: FetchFunction = async (input, init) => {
	const request = new Request(input, init);
	const body = request.body === null ? undefined : Buffer.from(await request.arrayBuffer());
	const headers = new Headers(request.headers);
	headers.set("accept-encoding", ACCEPT_ENCODING);
	if (body !== undefined) headers.set("content-length", String(body.byteLength));
	return toResponse(await send(new URL(request.url), request, headers, body));
};

/** Send one request and resolve with the response headers, before its body. */
function send(url: URL, request: Request, headers: Headers, body: Buffer | undefined): Promise<IncomingMessage> {
	return new Promise((resolve, reject) => {
		const outgoing = (url.protocol === "https:" ? httpsRequest : httpRequest)(
			url,
			{
				method: request.method,
				headers: Object.fromEntries(headers),
				// The caller's abort keeps its meaning: it cancels the request and the
				// response body.
				signal: request.signal,
			},
			resolve,
		);
		outgoing.once("error", reject);
		outgoing.end(body);
	});
}

/** Wrap a Node response in the `Response` pi-ai reads. */
function toResponse(incoming: IncomingMessage): Response {
	const headers = new Headers();
	for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
		headers.append(incoming.rawHeaders[index]!, incoming.rawHeaders[index + 1]!);
	}
	const status = incoming.statusCode ?? 500;
	const init = { status, statusText: incoming.statusMessage, headers };
	if (status === 204 || status === 205 || status === 304) {
		incoming.resume();
		return new Response(null, init);
	}
	return new Response(Readable.toWeb(decompress(incoming, headers)) as unknown as ReadableStream<Uint8Array>, init);
}

/**
 * Undo the response encoding this client advertised. `identity`, an empty
 * value, and an encoding it did not ask for pass through, which is what a
 * server that ignores `Accept-Encoding` sends.
 */
function decompress(incoming: IncomingMessage, headers: Headers): Readable {
	const encoding = headers.get("content-encoding")?.trim().toLowerCase();
	if (encoding === "gzip" || encoding === "x-gzip") return incoming.pipe(createGunzip());
	if (encoding === "deflate") return incoming.pipe(createInflate());
	if (encoding === "br") return incoming.pipe(createBrotliDecompress());
	if (encoding === "zstd") return incoming.pipe(createZstdDecompress());
	return incoming;
}
