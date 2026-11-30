import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createSseParser,
  splitResponseHead,
  createChunkDecoder,
  eventsRequest,
  parseBaseUrl,
  nextBackoff,
  bytesToBinary,
} from "../mods/mergewise/sse.js";

// The /events example from openapi.yaml.
const EXAMPLE = `event: state-changed
data: {}

event: review-started
data: {"review_id": 42, "refs": ["gl-1:acme/api:12", "gl-1:acme/web:31"]}

event: tick
data: {"at": "2026-11-30T10:00:04Z", "seen": 4, "due": 0}

event: review-finished
data: {"review_id": 42, "status": "done", "verdict": "none"}
`;
// openapi.yaml's literal block drops the stream's final blank line; a real stream ends each event with one.
const STREAM = EXAMPLE + "\n";

const feedAll = (parser, text, size) => {
  const out = [];
  for (let i = 0; i < text.length; i += size) out.push(...parser.feed(text.slice(i, i + size)));
  return out;
};

test("parses the contract example fed in small chunks", () => {
  const events = feedAll(createSseParser(), STREAM, 7);
  assert.deepEqual(events.map((e) => e.event), ["state-changed", "review-started", "tick", "review-finished"]);
  assert.deepEqual(events[1], {
    event: "review-started",
    data: { review_id: 42, refs: ["gl-1:acme/api:12", "gl-1:acme/web:31"] },
  });
});

test("CRLF line endings, even split between chunks, parse the same", () => {
  const crlf = STREAM.replaceAll("\n", "\r\n");
  for (const size of [1, 2, 5]) {
    assert.equal(feedAll(createSseParser(), crlf, size).length, 4, `chunk size ${size}`);
  }
});

test("an unterminated last event is not emitted (SSE spec), as in the raw contract example", () => {
  assert.equal(createSseParser().feed(EXAMPLE).length, 3);
});

test("UTF-8 data split across chunks decodes once complete", () => {
  const bytes = new TextEncoder().encode('data: {"title": "Café ✓"}\n\n');
  const p = createSseParser();
  const out = [];
  for (const b of bytes) out.push(...p.feed(bytesToBinary(new Uint8Array([b]))));
  assert.deepEqual(out, [{ event: "message", data: { title: "Café ✓" } }]);
});

test("comments are ignored and multi-line data is joined", () => {
  const p = createSseParser();
  assert.deepEqual(p.feed(": ping\n\n"), []);
  assert.deepEqual(p.feed("data: a\ndata: b\n\n"), [{ event: "message", data: "a\nb" }]);
});

test("an event is not emitted before its blank line", () => {
  const p = createSseParser();
  assert.deepEqual(p.feed("event: tick\ndata: {}\n"), []);
  assert.deepEqual(p.feed("\n"), [{ event: "tick", data: {} }]);
});

test("splitResponseHead waits for the whole head", () => {
  assert.equal(splitResponseHead("HTTP/1.0 200 OK\r\nContent-Type: text/event-stream\r\n"), null);
  assert.deepEqual(splitResponseHead("HTTP/1.0 200 OK\r\nContent-Type: text/event-stream\r\n\r\nevent: tick\n"), {
    status: 200,
    chunked: false,
    rest: "event: tick\n",
  });
  assert.equal(splitResponseHead("HTTP/1.1 200 OK\r\ntransfer-encoding: Chunked\r\n\r\n").chunked, true);
  assert.equal(splitResponseHead("HTTP/1.1 401 Unauthorized\r\n\r\n{}").status, 401);
});

test("the chunk decoder joins chunks split anywhere", () => {
  const d = createChunkDecoder();
  const raw = "5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n";
  const half = 9;
  assert.equal(d.feed(raw.slice(0, half)) + d.feed(raw.slice(half)), "hello world");
});

test("eventsRequest is a well-formed HTTP/1.1 GET with the bearer token and Host", () => {
  const req = eventsRequest({ host: "127.0.0.1", port: 8777, path: "/api/v1/events", token: "t" });
  assert.ok(req.startsWith("GET /api/v1/events HTTP/1.1\r\n"));
  assert.ok(req.includes("Host: 127.0.0.1:8777\r\n"));
  assert.ok(req.includes("Authorization: Bearer t\r\n"));
  assert.ok(req.includes("Accept: text/event-stream\r\n"));
  assert.ok(req.endsWith("\r\n\r\n"));
});

test("parseBaseUrl", () => {
  assert.deepEqual(parseBaseUrl("http://127.0.0.1:8777/api/v1"), { host: "127.0.0.1", port: 8777, basePath: "/api/v1" });
  assert.deepEqual(parseBaseUrl("http://localhost/api/v1/"), { host: "localhost", port: 80, basePath: "/api/v1" });
  assert.throws(() => parseBaseUrl("https://127.0.0.1:8766/api/v1"));
});

test("nextBackoff doubles from 5 s up to 60 s", () => {
  assert.equal(nextBackoff(null), 5000);
  assert.equal(nextBackoff(5000), 10000);
  assert.equal(nextBackoff(40000), 60000);
  assert.equal(nextBackoff(60000), 60000);
});

test("the chunk decoder survives one byte at a time and multi-digit hex sizes", () => {
  const payload = "x".repeat(26) + "\nevent: tick\n";
  const raw = `1a\r\n${payload.slice(0, 26)}\r\nd\r\n${payload.slice(26)}\r\n0\r\n\r\n`;
  const d = createChunkDecoder();
  let out = "";
  for (const ch of raw) out += d.feed(ch);
  assert.equal(out, payload);
});

// ---- M2: bounded buffers ----

test("M2: a line that never ends is cut off at 64 KiB", async () => {
  const { MAX_EVENT_BYTES } = await import("../mods/mergewise/sse.js");
  assert.equal(MAX_EVENT_BYTES, 64 * 1024);
  const p = createSseParser();
  const chunk = "a".repeat(8192);
  assert.throws(() => {
    for (let i = 0; i < 10; i++) p.feed(i === 0 ? `data: ${chunk}` : chunk);
  }, /larger than 64 KiB/);
});

test("M2: an event whose data lines never end is cut off at 64 KiB", () => {
  const p = createSseParser();
  const line = `data: ${"b".repeat(1000)}\n`;
  assert.throws(() => {
    for (let i = 0; i < 80; i++) p.feed(line);
  }, /larger than 64 KiB/);
});

test("M2: an event just under the cap still arrives", () => {
  const p = createSseParser();
  const big = "c".repeat(60 * 1024);
  assert.deepEqual(p.feed(`data: ${big}\n\n`), [{ event: "message", data: big }]);
});

test("M2: a chunk-size line longer than 16 bytes ends the stream", () => {
  const d = createChunkDecoder();
  assert.throws(() => d.feed("f".repeat(20)), /chunk size/);
});

// ---- L1: malformed UTF-8 never throws ----

test("L1: bytes beyond U+10FFFF or invalid lead bytes decode to U+FFFD instead of throwing", async () => {
  const { utf8FromBinary } = await import("../mods/mergewise/sse.js");
  assert.doesNotThrow(() => utf8FromBinary("\xf7\xbf\xbf\xbf"));
  assert.ok(utf8FromBinary("\xf7\xbf\xbf\xbf").startsWith("�"));
  assert.ok(utf8FromBinary("\xf4\x90\x80\x80").startsWith("�")); // U+110000
  assert.equal(utf8FromBinary("\xff"), "�");
  assert.equal(utf8FromBinary("\xf0\x9f\x98\x80"), "😀");
  assert.equal(utf8FromBinary("caf\xc3\xa9"), "café");
});

test("L1: a malformed byte in event data does not kill the parser", () => {
  const p = createSseParser();
  assert.doesNotThrow(() => p.feed('data: {"t": "\xf7\xbf\xbf\xbf"}\n\n'));
});

// ---- L2: a malformed chunk size ends the stream instead of leaving it deaf ----

test("L2: a chunk size that is not hex throws", () => {
  assert.throws(() => createChunkDecoder().feed("zz\r\nhello\r\n"), /chunk size/);
  assert.throws(() => createChunkDecoder().feed("-5\r\n"), /chunk size/);
  assert.equal(createChunkDecoder().feed("5;ext=1\r\nhello\r\n"), "hello");
});

// ---- L3: a stream that opened resets the backoff, even if it carried only heartbeats ----

test("L3: after a stream that got a 200 head, reconnect in 5 s however long the backoff had grown", async () => {
  const { nextReconnectDelay } = await import("../mods/mergewise/sse.js");
  assert.equal(nextReconnectDelay(40000, { status: 200, events: 0 }), 5000);
  assert.equal(nextReconnectDelay(null, { status: 200, events: 3 }), 5000);
});

test("L3: a stream that never opened keeps backing off", async () => {
  const { nextReconnectDelay } = await import("../mods/mergewise/sse.js");
  assert.equal(nextReconnectDelay(null, { status: 0, events: 0 }), 5000);
  assert.equal(nextReconnectDelay(10000, { status: 0, events: 0 }), 20000);
  assert.equal(nextReconnectDelay(10000, { status: 401, events: 0 }), 20000);
  assert.equal(nextReconnectDelay(60000, { status: 0, events: 0 }), 60000);
});
