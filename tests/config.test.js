import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULTS, mergeConfig, expandHome, parseConfigText } from "../mods/mergewise/config.js";

test("mergeConfig with no layers gives the defaults", () => {
  assert.deepEqual(mergeConfig(), DEFAULTS);
});

test("later layers win and a trailing slash is stripped from the base URL", () => {
  const c = mergeConfig(DEFAULTS, { api_base_url: "http://127.0.0.1:8777/api/v1/" }, { token_file: "/tmp/t" });
  assert.equal(c.api_base_url, "http://127.0.0.1:8777/api/v1");
  assert.equal(c.token_file, "/tmp/t");
});

test("null layers and undefined values are skipped", () => {
  const c = mergeConfig(DEFAULTS, null, undefined, { dashboard_url: undefined });
  assert.deepEqual(c, DEFAULTS);
});

test("unknown keys are dropped", () => {
  assert.equal("evil" in mergeConfig({ evil: 1 }), false);
});

test("poll_s is clamped to 15..600", () => {
  assert.equal(mergeConfig({ poll_s: 1 }).poll_s, 15);
  assert.equal(mergeConfig({ poll_s: 9999 }).poll_s, 600);
});

test("expandHome expands ~ and ~/ only", () => {
  assert.equal(expandHome("~/.config/mergewise/api-token", "/home/alice"), "/home/alice/.config/mergewise/api-token");
  assert.equal(expandHome("~", "/home/alice"), "/home/alice");
  assert.equal(expandHome("/etc/x", "/home/alice"), "/etc/x");
  assert.equal(expandHome("~bob/x", "/home/alice"), "~bob/x");
});

test("parseConfigText never throws", () => {
  assert.equal(parseConfigText("{bad"), null);
  assert.equal(parseConfigText(null), null);
  assert.equal(parseConfigText("[1]"), null);
  assert.deepEqual(parseConfigText('{"poll_s":30}'), { poll_s: 30 });
});

test("the committed config.json equals the defaults", async () => {
  const { readFile } = await import("node:fs/promises");
  const text = await readFile(new URL("../mods/mergewise/config.json", import.meta.url), "utf8");
  assert.deepEqual(JSON.parse(text), DEFAULTS);
});

test("resolveTokenFile: config wins, then MERGEWISE_HOME, then XDG_CONFIG_HOME, then ~/.config", async () => {
  const { resolveTokenFile } = await import("../mods/mergewise/config.js");
  const home = "/home/alice";
  assert.equal(resolveTokenFile(mergeConfig({ token_file: "~/t" }), { MERGEWISE_HOME: "/srv/mw" }, home), "/home/alice/t");
  assert.equal(resolveTokenFile(mergeConfig(), { MERGEWISE_HOME: "/srv/mw/" }, home), "/srv/mw/api-token");
  assert.equal(
    resolveTokenFile(mergeConfig(), { MERGEWISE_HOME: "", XDG_CONFIG_HOME: "/home/alice/.xdg" }, home),
    "/home/alice/.xdg/mergewise/api-token",
  );
  assert.equal(resolveTokenFile(mergeConfig(), {}, home), "/home/alice/.config/mergewise/api-token");
});

test("values of the wrong type fall back to the defaults", () => {
  const c = mergeConfig({ token_file: 5, api_base_url: ["x"], dashboard_url: {}, poll_s: "fast" });
  assert.deepEqual(c, DEFAULTS);
  assert.equal(mergeConfig({ token_file: "~/t", dashboard_url: "http://localhost:5173" }).token_file, "~/t");
});

test("once: the env probe runs a single time however often the mod reconnects", async () => {
  const { once } = await import("../mods/mergewise/config.js");
  let calls = 0;
  const probe = once(async () => {
    calls += 1;
    return { MERGEWISE_HOME: "/srv/mw" };
  });
  const [a, b] = await Promise.all([probe(), probe()]);
  const c = await probe();
  assert.equal(calls, 1);
  assert.deepEqual([a, b, c], [{ MERGEWISE_HOME: "/srv/mw" }, { MERGEWISE_HOME: "/srv/mw" }, { MERGEWISE_HOME: "/srv/mw" }]);
});
