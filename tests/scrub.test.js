import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { lineHits } from "./scrub.js";

// Planted strings are built from pieces so this file does not contain what it looks for.
const join = (...parts) => parts.join("");

const root = new URL("..", import.meta.url);
const files = () =>
  execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);

test("no private names, home paths or real-looking tokens in the repo", () => {
  const hits = [];
  for (const file of files()) {
    let data;
    try {
      data = readFileSync(new URL(file, root));
    } catch {
      continue; // deleted in the working tree
    }
    if (data.includes(0)) continue; // binary (images): checked by looking at them, and with strings(1)
    data.toString("utf8").split("\n").forEach((line, i) => {
      for (const hit of lineHits(line)) hits.push(`${file}:${i + 1}: ${hit}`);
    });
  }
  assert.deepEqual(hits, []);
});

test("the scrub catches planted private strings", () => {
  assert.notDeepEqual(lineHits(`clone https://git.${join("digi", "kala")}.com/a/b`), []);
  assert.notDeepEqual(lineHits(`see ${join("Saj", "jad")} for access`), []);
  assert.notDeepEqual(lineHits(`cd ${join("/", "Users", "/")}alice/src`), []);
  assert.notDeepEqual(lineHits(`token ${join("gh", "p_")}${"a".repeat(24)}`), []);
  assert.notDeepEqual(lineHits(`token ${join("gl", "pat-")}${"a".repeat(24)}`), []);
});

test("names match only as whole tokens, as in the core repo: the owner's GitHub handle is not the bare name", () => {
  assert.deepEqual(lineHits(`git clone https://github.com/${join("saj", "jad")}Rabiee/mergewise-herdr.git`), []);
  assert.notDeepEqual(lineHits(`https://github.com/${join("saj", "jad")}/x`), []);
});

test("ticket keys with a private prefix are caught; ordinary text is not", () => {
  assert.notDeepEqual(lineHits(`fixes ${join("P", "P")}-12 today`), []);
  assert.deepEqual(lineHits("format HH:MM:SS and the core module, PR-12"), []);
});
