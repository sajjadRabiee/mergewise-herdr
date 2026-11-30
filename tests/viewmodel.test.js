import { test } from "node:test";
import assert from "node:assert/strict";
import { toViewModel, formatDuration } from "../mods/mergewise/viewmodel.js";
import { mergeConfig } from "../mods/mergewise/config.js";
import { stateFixture } from "./helpers.js";

const now = Date.parse("2026-11-30T10:05:00Z");
const config = mergeConfig({ token_file: "/home/alice/.config/mergewise/api-token" });
const vm = (state, over = {}) => toViewModel(state, { now, selectedRef: null, error: null, config, ...over });

test("formatDuration", () => {
  assert.equal(formatDuration(30_000), "now");
  assert.equal(formatDuration(4 * 60_000), "4m");
  assert.equal(formatDuration(65 * 60_000), "1h 5m");
  assert.equal(formatDuration(49 * 3600_000), "2d");
  assert.equal(formatDuration(-5_000), "now");
});

test("the running review shows its members, age and Herdr terminal", () => {
  assert.deepEqual(vm(stateFixture()).running, {
    reviewId: 42,
    title: "acme/api!12, acme/web!31",
    since: "13m",
    terminal: "t7",
  });
  const state = stateFixture();
  state.reviews[0].session = { kind: "headless", terminal: null };
  assert.equal(vm(state).running.terminal, null);
});

test("queue rows carry status labels, tones, the settle countdown and the selection", () => {
  const { queue } = vm(stateFixture(), { selectedRef: "gh-2:acme/cli:7" });
  assert.equal(queue.length, 2);
  const cli = queue.find((r) => r.ref === "gh-2:acme/cli:7");
  assert.deepEqual(
    { label: cli.statusLabel, tone: cli.tone, detail: cli.detail, selected: cli.selected, displayRef: cli.displayRef },
    { label: "Settling", tone: "idle", detail: "settles in 3m", selected: true, displayRef: "acme/cli#7" },
  );
  const api = queue.find((r) => r.ref === "gl-1:acme/api:12");
  assert.deepEqual({ label: api.statusLabel, tone: api.tone, detail: api.detail, selected: api.selected }, {
    label: "Reviewing",
    tone: "working",
    detail: "",
    selected: false,
  });
});

test("a settle window that has passed says so", () => {
  const vmLate = toViewModel(stateFixture(), { now: Date.parse("2026-11-30T11:00:00Z"), selectedRef: null, error: null, config });
  assert.equal(vmLate.queue.find((r) => r.status === "settle").detail, "settles now");
});

test("an unknown queue status falls back to Unknown", () => {
  const state = stateFixture();
  state.queue[1].status = "weird";
  const row = vm(state).queue[1];
  assert.equal(row.statusLabel, "Unknown");
  assert.equal(row.tone, "unknown");
});

test("recent reviews show verdicts", () => {
  const { reviews } = vm(stateFixture());
  const r41 = reviews.find((r) => r.id === 41);
  assert.deepEqual(
    { label: r41.verdictLabel, tone: r41.tone, comments: r41.comments, title: r41.title, when: r41.when },
    { label: "Needs changes", tone: "blocked", comments: 2, title: "acme/cli#5", when: "1h 43m ago" },
  );
  const r42 = reviews.find((r) => r.id === 42);
  assert.deepEqual({ label: r42.verdictLabel, tone: r42.tone }, { label: "Reviewing", tone: "working" });
});

test("verdict and failure labels", () => {
  const state = stateFixture();
  const base = state.reviews[1];
  state.reviews = [
    { ...base, id: 1, verdict: "none" },
    { ...base, id: 2, verdict: "critical" },
    { ...base, id: 3, status: "failed", verdict: null, error: "timeout" },
    { ...base, id: 4, status: "stalled", verdict: null },
    { ...base, id: 5, status: "skipped-closed", verdict: null },
    { ...base, id: 6, status: "queued", verdict: null },
  ];
  const got = vm(state).reviews.map((r) => [r.verdictLabel, r.tone]);
  assert.deepEqual(got, [
    ["No findings", "done"],
    ["Critical", "blocked"],
    ["Failed", "blocked"],
    ["Stalled", "blocked"],
    ["Skipped", "idle"],
  ]);
  assert.equal(vm(state).reviews[2].error, "timeout");
});

test("at most five recent reviews", () => {
  const state = stateFixture();
  state.reviews = Array.from({ length: 8 }, (_, i) => ({ ...state.reviews[1], id: 100 - i }));
  assert.equal(vm(state).reviews.length, 5);
});

test("service status: running with the next check, paused with its reason", () => {
  assert.deepEqual(vm(stateFixture()).service, { label: "Running", tone: "done", detail: "next check now" });
  const later = toViewModel(stateFixture(), { now: now - 3 * 60_000, selectedRef: null, error: null, config });
  assert.equal(later.service.detail, "next check in 3m");
  const state = stateFixture();
  state.service.paused = true;
  state.service.pause_reason = "on holiday";
  assert.deepEqual(vm(state).service, { label: "Paused", tone: "idle", detail: "on holiday" });
});

test("connections with a last error are listed as warnings", () => {
  const state = stateFixture();
  state.connections[0].last_error = "token-expired";
  assert.deepEqual(vm(state).connections, [{ id: "gl-1", label: "Work GitLab", text: "token-expired", tone: "error" }]);
  assert.deepEqual(vm(stateFixture()).connections, []);
});

test("the dashboard URL comes from the config, then the service", () => {
  assert.equal(vm(stateFixture()).dashboardUrl, "http://localhost:5173");
  const state = stateFixture();
  state.service.dashboard_url = null;
  assert.equal(vm(state).dashboardUrl, null);
  assert.equal(vm(state, { config: mergeConfig({ dashboard_url: "http://127.0.0.1:9000" }) }).dashboardUrl, "http://127.0.0.1:9000");
});

test("no token: offline with the token path in the banner", () => {
  const v = vm(null, { error: { code: "no-token", message: "" }, tokenFile: "/home/alice/.config/mergewise/api-token" });
  assert.equal(v.service.label, "Offline");
  assert.match(v.banner.text, /No API token at \/home\/alice\/\.config\/mergewise\/api-token/);
  assert.ok(v.banner.hint);
  assert.deepEqual(v.queue, []);
  assert.equal(v.running, null);
});

test("unreachable with earlier data keeps it and marks it stale", () => {
  const message = "Can't reach mergewise at http://127.0.0.1:8777/api/v1";
  const v = vm(stateFixture(), { error: { code: "unreachable", message } });
  assert.equal(v.stale, true);
  assert.equal(v.banner.text, message);
  assert.equal(v.banner.hint, "Is `mergewise serve` running?");
  assert.equal(v.queue.length, 2);
  assert.equal(vm(stateFixture()).stale, false);
});

test("a rejected token gets its own banner", () => {
  const v = vm(null, { error: { code: "unauthorized", message: "missing or invalid bearer token" } });
  assert.equal(v.banner.text, "Token rejected by mergewise");
});

test("other errors show their message", () => {
  assert.equal(vm(null, { error: { code: "http-500", message: "mergewise answered 500" } }).banner.text, "mergewise answered 500");
});

test("no state and no error yet: connecting", () => {
  const v = vm(null);
  assert.equal(v.service.label, "Connecting…");
  assert.equal(v.banner, null);
});

test("an empty service has empty lists", () => {
  const state = stateFixture();
  Object.assign(state, { queue: [], reviews: [], connections: [] });
  state.service.running_review_id = null;
  const v = vm(state);
  assert.deepEqual([v.running, v.queue, v.reviews], [null, [], []]);
  assert.deepEqual(v.empty, { queue: "Nothing to review", reviews: "No reviews yet" });
});

test("today's counts for the header, failures only when there are some", () => {
  const state = stateFixture();
  state.service.today = { reviewed: 3, comments: 7, failed: 0 };
  assert.deepEqual(vm(state).today, { text: "Today: 3 reviewed · 7 comments", failed: 0 });
  state.service.today.failed = 2;
  assert.deepEqual(vm(state).today, { text: "Today: 3 reviewed · 7 comments · 2 failed", failed: 2 });
  delete state.service.today;
  assert.equal(vm(state).today, null);
  assert.equal(vm(null).today, null);
});

test("keepSelection drops a selection whose item left the queue", async () => {
  const { keepSelection } = await import("../mods/mergewise/viewmodel.js");
  const state = stateFixture();
  assert.equal(keepSelection("gh-2:acme/cli:7", state), "gh-2:acme/cli:7");
  state.queue = state.queue.filter((r) => r.ref !== "gh-2:acme/cli:7");
  assert.equal(keepSelection("gh-2:acme/cli:7", state), null);
  assert.equal(keepSelection(null, state), null);
  // Without fresh state (offline), keep what the person chose.
  assert.equal(keepSelection("gh-2:acme/cli:7", null), "gh-2:acme/cli:7");
});

test("an undone review reads Undone, muted", () => {
  const state = stateFixture();
  state.reviews[1] = { ...state.reviews[1], status: "undone" };
  const row = vm(state).reviews.find((r) => r.id === state.reviews[1].id);
  assert.deepEqual({ label: row.verdictLabel, tone: row.tone }, { label: "Undone", tone: "muted" });
});

test("a connection with paused_reason gets one muted 'Posting paused' line", () => {
  const state = stateFixture();
  state.connections[0].paused_reason = "write-token";
  assert.deepEqual(vm(state).postingPaused, [{ id: "gl-1", text: "Posting paused on Work GitLab: write-token", tone: "muted" }]);
});

test("no paused_reason (or an older core without the field) shows no posting line", () => {
  assert.deepEqual(vm(stateFixture()).postingPaused, []);
  const state = stateFixture();
  for (const c of state.connections) delete c.paused_reason;
  assert.deepEqual(vm(state).postingPaused, []);
  assert.deepEqual(vm(null).postingPaused, []);
});

// ---- L5: a /state of the wrong shape is refused, not rendered ----

test("L5: isState accepts the contract example and refuses other JSON", async () => {
  const { isState } = await import("../mods/mergewise/viewmodel.js");
  assert.equal(isState(stateFixture()), true);
  for (const bad of [{}, null, [], "ok", { service: {}, queue: [], reviews: [], connections: [] }, { ...stateFixture(), queue: {} }]) {
    assert.equal(isState(bad), false, JSON.stringify(bad)?.slice(0, 40));
  }
});

test("L5: a bad-state error gets a banner that points at the URL", () => {
  const v = vm(null, { error: { code: "bad-state", message: "mergewise answered /state with an unexpected shape" } });
  assert.equal(v.banner.text, "mergewise answered /state with an unexpected shape");
  assert.equal(v.banner.hint, "Is api_base_url the mergewise service, and is it up to date?");
});

test("R3: the no-token hint names the commands that create the token", () => {
  const v = vm(null, { error: { code: "no-token", message: "" }, tokenFile: "/home/alice/.config/mergewise/api-token" });
  assert.equal(v.banner.hint, "Run `mergewise serve` (or `mergewise init`) to create it, or set token_file in config.local.json");
});
