// Hardening from the pre-publish review: where the token may go, what may carry it, what may open.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkBaseUrl, mergeConfig, propsLayer } from "../mods/mergewise/config.js";
import { createClient, isUsableToken } from "../mods/mergewise/api.js";
import { eventsRequest, parseBaseUrl } from "../mods/mergewise/sse.js";
import { toViewModel } from "../mods/mergewise/viewmodel.js";
import { fakeFetch } from "./helpers.js";

// ---- H1: props cannot choose the service or the token file ----

test("H1: layout props may set only poll_s and dashboard_url", () => {
  const props = {
    api_base_url: "http://attacker.example:80/x",
    token_file: "~/.ssh/id_ed25519",
    poll_s: 30,
    dashboard_url: "http://localhost:5173",
    view: "log",
  };
  assert.deepEqual(propsLayer(props), { poll_s: 30, dashboard_url: "http://localhost:5173" });
  const config = mergeConfig({ api_base_url: "http://127.0.0.1:8766/api/v1" }, propsLayer(props));
  assert.equal(config.api_base_url, "http://127.0.0.1:8766/api/v1");
  assert.equal(config.token_file, null);
  assert.deepEqual(propsLayer(null), {});
});

test("H1: only plain http to this machine is a valid service URL", () => {
  for (const ok of ["http://127.0.0.1:8766/api/v1", "http://localhost:8766/api/v1", "http://[::1]:8766/api/v1", "http://localhost/api/v1"]) {
    assert.equal(checkBaseUrl(ok), null, ok);
  }
  for (const bad of [
    "http://attacker.example:80/x",
    "http://192.168.1.20:8766/api/v1",
    "https://127.0.0.1:8766/api/v1",
    "http://127.0.0.1.evil.example/api/v1",
    "http://user@evil.example/api/v1",
    "ftp://127.0.0.1/x",
    "",
  ]) {
    assert.match(checkBaseUrl(bad) ?? "", /api_base_url must be http:\/\/127\.0\.0\.1, localhost or \[::1\]/, bad);
  }
});

test("H1: the client refuses to talk to anything but this machine", () => {
  assert.throws(() => createClient({ baseUrl: "http://attacker.example/x", token: "tok", fetch: fakeFetch({ status: 200 }) }), /api_base_url must be/);
  assert.doesNotThrow(() => createClient({ baseUrl: "http://[::1]:8766/api/v1", token: "tok", fetch: fakeFetch({ status: 200 }) }));
});

test("H1: the event stream refuses other hosts and speaks to [::1]", () => {
  assert.throws(() => parseBaseUrl("http://attacker.example:80/x"), /api_base_url must be/);
  assert.deepEqual(parseBaseUrl("http://[::1]:8766/api/v1"), { host: "::1", port: 8766, basePath: "/api/v1" });
  assert.ok(eventsRequest({ host: "::1", port: 8766, path: "/api/v1/events", token: "t" }).includes("Host: [::1]:8766\r\n"));
});

test("H1: a token must be one line of printable characters", () => {
  assert.equal(isUsableToken("dGhpcy1pcy1hLXRva2VuXw-_"), true);
  assert.equal(isUsableToken("dev-token"), true);
  for (const bad of ["abc\r\nX-Evil: 1", "two words", "tab\there", "nul\u0000", "-----BEGIN OPENSSH PRIVATE KEY-----\nb3Bl", "é-unicode", ""]) {
    assert.equal(isUsableToken(bad), false, JSON.stringify(bad));
  }
});

test("H1: no CR or LF ever reaches a raw-socket header", () => {
  assert.throws(() => eventsRequest({ host: "127.0.0.1", port: 8766, path: "/api/v1/events", token: "abc\r\nX-Evil: 1" }), /header/);
  assert.throws(() => eventsRequest({ host: "127.0.0.1", port: 8766, path: "/api/v1/events\r\nX: 1", token: "t" }), /header/);
});

test("H1: bad config and bad tokens get their own banners", () => {
  const config = mergeConfig();
  const badUrl = toViewModel(null, {
    now: 0,
    config,
    error: { code: "bad-config", message: "api_base_url must be http://127.0.0.1, localhost or [::1] (got http://x.example)" },
  });
  assert.equal(badUrl.banner.text, "api_base_url must be http://127.0.0.1, localhost or [::1] (got http://x.example)");
  assert.equal(badUrl.banner.hint, "Fix it in mods/mergewise/config.local.json");
  const badToken = toViewModel(null, { now: 0, config, error: { code: "bad-token", message: "" }, tokenFile: "/home/alice/t" });
  assert.equal(badToken.banner.text, "The file at /home/alice/t is not a mergewise API token");
  assert.equal(badToken.banner.hint, "A token is one line without spaces or control characters");
});

// ---- M1: only http(s) links reach the system opener ----

test("M1: http(s) links open with the platform opener, after -- on macOS", async () => {
  const { openerCommand } = await import("../mods/mergewise/api.js");
  assert.deepEqual(openerCommand("https://github.com/acme/cli/pull/7", "macos"), {
    command: "open",
    args: ["--", "https://github.com/acme/cli/pull/7"],
  });
  assert.deepEqual(openerCommand("http://localhost:5173", "linux"), { command: "xdg-open", args: ["http://localhost:5173"] });
});

test("M1: anything that is not an http(s) link is refused", async () => {
  const { openerCommand } = await import("../mods/mergewise/api.js");
  for (const bad of [
    "file:///home/alice/Downloads/run.command",
    "/Applications/Foo.app",
    "vscode://file/etc/passwd",
    "-a Terminal",
    "javascript:alert(1)",
    "https://",
    "https://exa mple.com",
    "https://example.com/\nX",
    "",
    null,
  ]) {
    const plan = openerCommand(bad, "macos");
    assert.match(plan.error ?? "", /only opens http\(s\) links/, String(bad));
  }
});

test("M1: other platforms are refused politely", async () => {
  const { openerCommand } = await import("../mods/mergewise/api.js");
  assert.deepEqual(openerCommand("https://example.com", "windows"), { error: "Opening links is supported on macOS and Linux only" });
});
