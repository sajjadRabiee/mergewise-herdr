import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

// Built from pieces so this file does not contain what it looks for.
const join = (...parts) => parts.join("");
const WORDS = [
  join("digi", "kala"),
  join("super", "nova"),
  join("pricing", "1"),
  join("nex", "us"),
  join("saj", "jad"),
  join("/", "Users", "/"),
];
const TOKEN = new RegExp(`(${join("gl", "pat-")}|${join("gh", "p_")}|${join("github", "_pat_")})\\w{20,}`);

const root = new URL("..", import.meta.url);
const files = () =>
  execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);

test("no private names, home paths or real-looking tokens in the repo", () => {
  const hits = [];
  for (const file of files()) {
    let text;
    try {
      text = readFileSync(new URL(file, root), "utf8");
    } catch {
      continue; // deleted in the working tree
    }
    const lower = text.toLowerCase();
    for (const word of WORDS) if (lower.includes(word.toLowerCase())) hits.push(`${file}: ${word}`);
    if (TOKEN.test(text)) hits.push(`${file}: token-like string`);
  }
  assert.deepEqual(hits, []);
});

test("the scrub check itself catches a banned word", () => {
  assert.ok(`see ${WORDS[0]} docs`.toLowerCase().includes(WORDS[0]));
  assert.ok(TOKEN.test(`${join("gh", "p_")}${"a".repeat(24)}`));
});
