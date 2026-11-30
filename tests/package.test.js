import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("R5: package.json declares the Node version the test glob needs", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  // `node --test "tests/*.test.js"` expands the glob itself only from Node 21.
  assert.equal(pkg.engines?.node, ">=21");
});
