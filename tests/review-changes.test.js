// "Review changes": queue rows that changed since their last review. Written against a hand-made
// fixture (ChangeRequestRow.last_reviewed_head / changed_since_review) before the contract lands.
import { test } from "node:test";
import assert from "node:assert/strict";
import { toViewModel } from "../mods/mergewise/viewmodel.js";
import { planAction } from "../mods/mergewise/api.js";
import { mergeConfig } from "../mods/mergewise/config.js";
import { stateFixture } from "./helpers.js";

const now = Date.parse("2026-11-30T10:05:00Z");
const config = mergeConfig();
const CLI = "gh-2:acme/cli:7";
const API = "gl-1:acme/api:12";

/** The contract example, with acme/cli#7 reviewed at an older head and pushed to since. */
function changedState() {
  const state = stateFixture();
  for (const row of state.queue) {
    row.last_reviewed_head = null;
    row.changed_since_review = false;
  }
  const cli = state.queue.find((r) => r.ref === CLI);
  cli.status = "due";
  cli.last_reviewed_head = "1a2b3c4d";
  cli.changed_since_review = true;
  return state;
}

const row = (state, ref, selectedRef = null) =>
  toViewModel(state, { now, selectedRef, error: null, config }).queue.find((r) => r.ref === ref);

test("a row changed since its review carries the 'new changes' marker", () => {
  const cli = row(changedState(), CLI);
  assert.deepEqual(
    { changed: cli.changed, marker: cli.marker, reviewedBefore: cli.reviewedBefore },
    { changed: true, marker: "new changes", reviewedBefore: true },
  );
});

test("a row never reviewed, or unchanged, has no marker", () => {
  const api = row(changedState(), API);
  assert.deepEqual(
    { changed: api.changed, marker: api.marker, reviewedBefore: api.reviewedBefore },
    { changed: false, marker: null, reviewedBefore: false },
  );
  const state = changedState();
  state.queue.find((r) => r.ref === CLI).changed_since_review = false;
  assert.equal(row(state, CLI).marker, null);
  assert.equal(row(state, CLI).reviewedBefore, true);
});

test("rows from a core without the new fields read as unchanged", () => {
  const cli = row(stateFixture(), CLI);
  assert.deepEqual({ changed: cli.changed, marker: cli.marker, reviewedBefore: cli.reviewedBefore }, {
    changed: false,
    marker: null,
    reviewedBefore: false,
  });
});

test("review-changes asks for a changes-only review of the selected row", () => {
  assert.deepEqual(planAction("review-changes", { state: changedState(), selectedRef: CLI, config }), {
    kind: "request",
    method: "POST",
    path: "/change-requests/gh-2%3Aacme%2Fcli%3A7/review-now",
    body: { scope: "changes" },
    done: "Review of new changes requested for acme/cli#7",
  });
});

test("review-changes on a row with no new changes explains instead of calling the service", () => {
  assert.deepEqual(planAction("review-changes", { state: changedState(), selectedRef: API, config }), {
    kind: "error",
    message: "No new changes in acme/api!12 since its last review",
  });
});

test("review-changes needs a selection, like review-now", () => {
  assert.deepEqual(planAction("review-changes", { state: changedState(), selectedRef: null, config }), {
    kind: "error",
    message: "Select a change request in the mergewise panel first",
  });
  assert.deepEqual(planAction("review-changes", { state: null, selectedRef: CLI, config }), {
    kind: "error",
    message: "No state from mergewise yet",
  });
});

test("review-now always asks for a full review", () => {
  assert.deepEqual(planAction("review-now", { state: changedState(), selectedRef: CLI, config }), {
    kind: "request",
    method: "POST",
    path: "/change-requests/gh-2%3Aacme%2Fcli%3A7/review-now",
    body: { scope: "full" },
    done: "Full review requested for acme/cli#7",
  });
  assert.deepEqual(planAction("review-now", { state: changedState(), selectedRef: API, config }).body, { scope: "full" });
});

test("the full-review button reads 'Full review' once a row was reviewed, else 'Review now'", () => {
  assert.equal(row(changedState(), CLI).reviewNowLabel, "Full review");
  assert.equal(row(changedState(), API).reviewNowLabel, "Review now");
});
