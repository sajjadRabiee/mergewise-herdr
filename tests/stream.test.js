import { test } from "node:test";
import assert from "node:assert/strict";
import { openEventStream } from "../mods/mergewise/stream.js";

/** A fake of gpui-shell's `net`: answers with the given byte chunks, records what was written. */
function fakeNet(chunks, { fail = null } = {}) {
  const enc = new TextEncoder();
  const net = {
    connected: null,
    written: "",
    closed: false,
    async connect(host, port) {
      if (fail) throw fail;
      net.connected = { host, port };
      const queue = chunks.map((c) => (typeof c === "string" ? enc.encode(c) : c));
      return {
        write: async (data) => {
          net.written += data;
        },
        read: async () => (net.closed ? null : (queue.shift() ?? null)),
        close: () => {
          net.closed = true;
        },
      };
    },
  };
  return net;
}

const HEAD = "HTTP/1.0 200 OK\r\nContent-Type: text/event-stream\r\n\r\n";
const BODY = 'event: state-changed\ndata: {}\n\nevent: tick\ndata: {"seen": 4}\n\n';

test("connects with the right request and delivers events across chunks", async () => {
  const net = fakeNet([HEAD.slice(0, 10), HEAD.slice(10) + BODY.slice(0, 20), BODY.slice(20)]);
  const events = [];
  const s = openEventStream({ net, baseUrl: "http://127.0.0.1:8777/api/v1", token: "tok", onEvent: (e) => events.push(e) });
  assert.deepEqual(await s.done, { status: 200, events: 2 });
  assert.deepEqual(net.connected, { host: "127.0.0.1", port: 8777 });
  assert.ok(net.written.startsWith("GET /api/v1/events HTTP/1.1\r\n"));
  assert.ok(net.written.includes("Authorization: Bearer tok\r\n"));
  assert.deepEqual(events.map((e) => e.event), ["state-changed", "tick"]);
  assert.equal(net.closed, true);
});

test("a chunked body is decoded", async () => {
  const body = "event: tick\ndata: {}\n\n";
  const chunked = `${body.length.toString(16)}\r\n${body}\r\n0\r\n\r\n`;
  const net = fakeNet(["HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n", chunked]);
  const events = [];
  const s = openEventStream({ net, baseUrl: "http://127.0.0.1:8766/api/v1", token: "t", onEvent: (e) => events.push(e) });
  assert.deepEqual(await s.done, { status: 200, events: 1 });
  assert.equal(events[0].event, "tick");
});

test("a non-200 answer ends the stream with its status and no events", async () => {
  const net = fakeNet(['HTTP/1.0 401 Unauthorized\r\n\r\n{"error":{}}']);
  const s = openEventStream({ net, baseUrl: "http://127.0.0.1:8777/api/v1", token: "bad", onEvent: () => assert.fail() });
  assert.deepEqual(await s.done, { status: 401, events: 0 });
});

test("a refused connection resolves with status 0 and the error", async () => {
  const net = fakeNet([], { fail: new Error("connection refused") });
  const s = openEventStream({ net, baseUrl: "http://127.0.0.1:8777/api/v1", token: "t", onEvent: () => {} });
  const result = await s.done;
  assert.equal(result.status, 0);
  assert.equal(result.events, 0);
  assert.match(String(result.error), /connection refused/);
});

test("close() stops reading", async () => {
  const net = fakeNet([HEAD, BODY]);
  const s = openEventStream({ net, baseUrl: "http://127.0.0.1:8777/api/v1", token: "t", onEvent: () => s.close() });
  const result = await s.done;
  assert.equal(result.events, 1);
  assert.equal(net.closed, true);
});

const never = () => new Promise(() => {});

test("onOpen runs once, after a 200 head", { timeout: 2000 }, async () => {
  let opened = 0;
  const net = fakeNet([HEAD, BODY]);
  const s = openEventStream({ net, baseUrl: "http://127.0.0.1:8777/api/v1", token: "t", onEvent: () => {}, onOpen: () => opened++ });
  await s.done;
  assert.equal(opened, 1);
  const s401 = openEventStream({
    net: fakeNet(["HTTP/1.0 401 Unauthorized\r\n\r\n"]),
    baseUrl: "http://127.0.0.1:8777/api/v1",
    token: "t",
    onEvent: () => {},
    onOpen: () => assert.fail("not open"),
  });
  await s401.done;
});

test("a connect that never answers times out", { timeout: 2000 }, async () => {
  const net = { connect: never };
  const waits = [];
  const sleep = (ms) => (waits.push(ms), Promise.resolve());
  // A fixed clock: the connect wait is the whole 5 s head deadline (M2), whatever the real time.
  const s = openEventStream({ net, sleep, now: () => 0, baseUrl: "http://127.0.0.1:8777/api/v1", token: "t", onEvent: () => {} });
  const result = await s.done;
  assert.equal(result.status, 0);
  assert.match(String(result.error), /timed out/);
  assert.deepEqual(waits, [5000]);
});

test("a silent stream times out after 45 s once open", { timeout: 2000 }, async () => {
  const enc = new TextEncoder();
  let reads = 0;
  let closed = false;
  const net = {
    connect: async () => ({
      write: async () => {},
      read: () => (reads++ === 0 ? Promise.resolve(enc.encode(HEAD)) : never()),
      close: () => {
        closed = true;
      },
    }),
  };
  const waits = [];
  // Resolve only the idle wait; the connect and head waits lose their races.
  const sleep = (ms) => (waits.push(ms), ms === 45000 ? Promise.resolve() : never());
  const s = openEventStream({ net, sleep, baseUrl: "http://127.0.0.1:8777/api/v1", token: "t", onEvent: () => {} });
  const result = await s.done;
  assert.equal(result.status, 200);
  assert.match(String(result.error), /timed out/);
  assert.ok(waits.includes(45000));
  assert.equal(closed, true);
});

// ---- M2: the head has one absolute deadline and a size cap ----

test("M2: a head dripping one byte at a time still times out after 5 s in total", { timeout: 2000 }, async () => {
  let t = 0;
  const net = {
    connect: async () => ({
      write: async () => {},
      read: async () => {
        t += 2000; // each byte takes 2 s: never 5 s apart, but 5 s in total after three
        return t > 100_000 ? null : new TextEncoder().encode("H"); // EOF eventually, so a bug fails instead of spinning
      },
      close: () => {},
    }),
  };
  const sleep = (ms) => (ms <= 0 ? Promise.resolve() : new Promise(() => {}));
  const s = openEventStream({ net, sleep, now: () => t, baseUrl: "http://127.0.0.1:8777/api/v1", token: "t", onEvent: () => {} });
  const result = await s.done;
  assert.equal(result.status, 0);
  assert.match(String(result.error), /timed out/);
  assert.ok(t <= 8000, `gave up at ${t} ms`);
});

test("M2: a head over 16 KiB ends the stream", { timeout: 2000 }, async () => {
  const net = fakeNet(["HTTP/1.1 200 OK\r\n" + "X-Pad: " + "p".repeat(17 * 1024) + "\r\n\r\n"]);
  const s = openEventStream({ net, baseUrl: "http://127.0.0.1:8777/api/v1", token: "t", onEvent: () => assert.fail() });
  const result = await s.done;
  assert.equal(result.status, 0);
  assert.match(String(result.error), /head/);
});

test("L2: a bad chunk size ends the stream with an error, so it reconnects", { timeout: 2000 }, async () => {
  const net = fakeNet(["HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n", "zz\r\nevent: tick\ndata: {}\n\n\r\n", ": ping\n"]);
  const s = openEventStream({ net, baseUrl: "http://127.0.0.1:8777/api/v1", token: "t", onEvent: () => assert.fail() });
  const result = await s.done;
  assert.equal(result.events, 0);
  assert.match(String(result.error), /chunk size/);
});

// ---- L4: a stale stream ending must not touch the state of a newer one ----

test("L4: an old stream that ends after a newer one started changes nothing", async () => {
  const { streamEndPlan } = await import("../mods/mergewise/stream.js");
  assert.deepEqual(streamEndPlan({ isCurrent: false, newerRunning: true, sleeping: false, ended: false }), {
    clearLive: false,
    refresh: false,
    reconnect: false,
  });
});

test("L4: the current stream ending clears live, refreshes and reconnects", async () => {
  const { streamEndPlan } = await import("../mods/mergewise/stream.js");
  assert.deepEqual(streamEndPlan({ isCurrent: true, newerRunning: false, sleeping: false, ended: false }), {
    clearLive: true,
    refresh: true,
    reconnect: true,
  });
});

test("L4: a stream stopped for a hidden window clears live but fetches nothing while hidden", async () => {
  const { streamEndPlan } = await import("../mods/mergewise/stream.js");
  assert.deepEqual(streamEndPlan({ isCurrent: false, newerRunning: false, sleeping: true, ended: false }), {
    clearLive: true,
    refresh: false,
    reconnect: false,
  });
  assert.deepEqual(streamEndPlan({ isCurrent: true, newerRunning: false, sleeping: false, ended: true }), {
    clearLive: true,
    refresh: false,
    reconnect: false,
  });
});
