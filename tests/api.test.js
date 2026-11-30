import { test } from "node:test";
import assert from "node:assert/strict";
import { refSegment, readToken, planAction, createClient, dashboardUrl, ApiError } from "../mods/mergewise/api.js";
import { mergeConfig } from "../mods/mergewise/config.js";
import { stateFixture, fakeFetch } from "./helpers.js";

const config = mergeConfig();
const ctx = (over = {}) => ({ state: stateFixture(), selectedRef: null, config, ...over });

test("refSegment encodes the opaque ref as one path segment", () => {
  assert.equal(refSegment("gl-1:acme/api:12"), "gl-1%3Aacme%2Fapi%3A12");
});

test("readToken trims and treats blank as missing", () => {
  assert.equal(readToken("  abc\n"), "abc");
  assert.equal(readToken("  "), null);
  assert.equal(readToken(null), null);
});

test("check-now posts /check-now", () => {
  assert.deepEqual(planAction("check-now", ctx()), { kind: "request", method: "POST", path: "/check-now", done: "Checking now" });
});

test("review-now posts for the selected change request", () => {
  assert.deepEqual(planAction("review-now", ctx({ selectedRef: "gh-2:acme/cli:7" })), {
    kind: "request",
    method: "POST",
    path: "/change-requests/gh-2%3Aacme%2Fcli%3A7/review-now",
    body: { scope: "full" },
    done: "Review requested for acme/cli#7",
  });
});

test("review-now without a selection, or with a ref no longer queued, is an error", () => {
  const none = planAction("review-now", ctx());
  assert.equal(none.kind, "error");
  assert.equal(none.message, "Select a change request in the mergewise panel first");
  assert.equal(planAction("review-now", ctx({ selectedRef: "gh-2:acme/cli:99" })).kind, "error");
});

test("toggle-pause pauses a running service and resumes a paused one", () => {
  assert.deepEqual(planAction("toggle-pause", ctx()), {
    kind: "request",
    method: "POST",
    path: "/service/pause",
    body: { reason: "paused from Herdr" },
    done: "Paused",
  });
  const state = stateFixture();
  state.service.paused = true;
  assert.deepEqual(planAction("toggle-pause", ctx({ state })), {
    kind: "request",
    method: "POST",
    path: "/service/resume",
    done: "Resumed",
  });
});

test("actions that need state fail politely without it", () => {
  const plan = planAction("toggle-pause", ctx({ state: null }));
  assert.deepEqual(plan, { kind: "error", message: "No state from mergewise yet" });
});

test("open-log opens the running review, else the newest", () => {
  assert.deepEqual(planAction("open-log", ctx()), { kind: "log", reviewId: 42 });
  const state = stateFixture();
  state.service.running_review_id = null;
  assert.deepEqual(planAction("open-log", ctx({ state })), { kind: "log", reviewId: 42 });
  state.reviews = [];
  assert.deepEqual(planAction("open-log", ctx({ state })), { kind: "error", message: "No reviews yet" });
});

test("open-dashboard: the mod config overrides the service's URL", () => {
  const state = stateFixture();
  state.service.dashboard_url = "http://127.0.0.1:8766/";
  const own = mergeConfig({ dashboard_url: "http://localhost:5173" });
  assert.deepEqual(planAction("open-dashboard", ctx({ state, config: own })), { kind: "open", url: "http://localhost:5173" });
  assert.deepEqual(planAction("open-dashboard", ctx({ state })), { kind: "open", url: "http://127.0.0.1:8766/" });
});

test("open-dashboard with no URL anywhere explains", () => {
  const message = "mergewise reports no dashboard URL; set dashboard_url in the mod config";
  const state = stateFixture();
  state.service.dashboard_url = null;
  assert.deepEqual(planAction("open-dashboard", ctx({ state })), { kind: "error", message });
  assert.deepEqual(planAction("open-dashboard", ctx({ state: null })), { kind: "error", message });
  assert.equal(dashboardUrl(null, config), null);
});

test("the contract example's running review is in Herdr terminal t7", () => {
  assert.deepEqual(planAction("focus-review", ctx()), { kind: "focus", terminal: "t7" });
  assert.deepEqual(planAction("open-dashboard", ctx()), { kind: "open", url: "http://localhost:5173" });
});

test("focus-review focuses the running review's Herdr terminal", () => {
  const state = stateFixture();
  state.reviews[0].session = { kind: "herdr", terminal: "t7" };
  assert.deepEqual(planAction("focus-review", ctx({ state })), { kind: "focus", terminal: "t7" });
});

test("focus-review refuses headless or unknown sessions, and idle services", () => {
  const notHerdr = { kind: "error", message: "The running review is not in a Herdr terminal" };
  const state = stateFixture();
  state.reviews[0].session = null;
  assert.deepEqual(planAction("focus-review", ctx({ state })), notHerdr);
  state.reviews[0].session = { kind: "headless", terminal: null };
  assert.deepEqual(planAction("focus-review", ctx({ state })), notHerdr);
  state.service.running_review_id = null;
  assert.deepEqual(planAction("focus-review", ctx({ state })), { kind: "error", message: "No review is running" });
});

test("unknown actions are errors", () => {
  assert.deepEqual(planAction("explode", ctx()), { kind: "error", message: "Unknown action explode" });
});

const BASE = "http://127.0.0.1:8777/api/v1";

test("client sends the bearer token and parses JSON", async () => {
  const fetch = fakeFetch({ status: 200, body: JSON.stringify({ ok: 1 }) });
  const client = createClient({ baseUrl: BASE, token: "tok", fetch });
  assert.deepEqual(await client.get("/state"), { ok: 1 });
  assert.equal(fetch.calls[0].url, `${BASE}/state`);
  assert.equal(fetch.calls[0].headers.Authorization, "Bearer tok");
  assert.equal(fetch.calls[0].method, "GET");
});

test("client posts JSON bodies with a content type", async () => {
  const fetch = fakeFetch({ status: 200, body: '{"paused":true}' });
  const client = createClient({ baseUrl: BASE, token: "tok", fetch });
  assert.deepEqual(await client.post("/service/pause", { reason: "x" }), { paused: true });
  assert.equal(fetch.calls[0].method, "POST");
  assert.equal(fetch.calls[0].headers["Content-Type"], "application/json");
  assert.equal(fetch.calls[0].body, '{"reason":"x"}');
});

test("client maps the API error shape", async () => {
  const fetch = fakeFetch({
    status: 401,
    body: JSON.stringify({ error: { code: "unauthorized", message: "missing or invalid bearer token" } }),
  });
  const client = createClient({ baseUrl: BASE, token: "bad", fetch });
  await assert.rejects(client.get("/state"), (e) => {
    assert.ok(e instanceof ApiError);
    assert.deepEqual({ status: e.status, code: e.code, message: e.message }, {
      status: 401,
      code: "unauthorized",
      message: "missing or invalid bearer token",
    });
    return true;
  });
});

test("client reports an unreachable service", async () => {
  const client = createClient({ baseUrl: BASE, token: "tok", fetch: fakeFetch(new Error("connection refused")) });
  await assert.rejects(client.get("/state"), { status: 0, code: "unreachable", message: `Can't reach mergewise at ${BASE}` });
});

test("client returns null for 202 with no body", async () => {
  const client = createClient({ baseUrl: BASE, token: "tok", fetch: fakeFetch({ status: 202, body: "" }) });
  assert.equal(await client.post("/check-now"), null);
});

test("client maps a non-API error body to http-<status>", async () => {
  const client = createClient({ baseUrl: BASE, token: "tok", fetch: fakeFetch({ status: 500, body: "boom" }) });
  await assert.rejects(client.get("/state"), { status: 500, code: "http-500", message: "mergewise answered 500: boom" });
});

test("client getText returns the plain body", async () => {
  const client = createClient({ baseUrl: BASE, token: "tok", fetch: fakeFetch({ status: 200, body: "line 1\n" }) });
  assert.equal(await client.getText("/reviews/41/log"), "line 1\n");
});

test("M3: a review terminal without a pane is peeked at, like the shipped agents mod does", async () => {
  const { focusCommand } = await import("../mods/mergewise/api.js");
  const panes = [{ pane: "p1", terminal: "t3" }, { pane: "p2", terminal: null, mod: "files" }];
  assert.deepEqual(focusCommand("t7", panes), { name: "terminal.peek", args: { terminal: "t7" } });
  assert.deepEqual(focusCommand("t7", []), { name: "terminal.peek", args: { terminal: "t7" } });
});

test("M3: a review terminal that has a pane gets that pane focused", async () => {
  const { focusCommand } = await import("../mods/mergewise/api.js");
  const panes = [{ pane: "p1", terminal: "t3" }, { pane: "p9", terminal: "t7" }];
  assert.deepEqual(focusCommand("t7", panes), { name: "pane.focus", args: { terminal: "t7" } });
});

test("M4: a request that never answers fails after 10 s with a timeout error", { timeout: 2000 }, async () => {
  const waits = [];
  const sleep = (ms) => (waits.push(ms), Promise.resolve());
  const hang = async () => new Promise(() => {});
  const client = createClient({ baseUrl: BASE, token: "tok", fetch: hang, sleep });
  await assert.rejects(client.get("/state"), { status: 0, code: "timeout", message: "mergewise did not answer within 10 s" });
  await assert.rejects(client.post("/check-now"), { code: "timeout" });
  assert.deepEqual(waits, [10000, 10000]);
});

test("M4: a body that never finishes also times out", { timeout: 2000 }, async () => {
  const fetch = async () => ({ status: 200, ok: true, text: () => new Promise(() => {}) });
  const client = createClient({ baseUrl: BASE, token: "tok", fetch, sleep: () => Promise.resolve() });
  await assert.rejects(client.getText("/reviews/41/log"), { code: "timeout" });
});

test("M4: a quick answer wins the race", { timeout: 2000 }, async () => {
  const client = createClient({ baseUrl: BASE, token: "tok", fetch: fakeFetch({ status: 200, body: "{}" }), sleep: () => new Promise(() => {}) });
  assert.deepEqual(await client.get("/state"), {});
});
