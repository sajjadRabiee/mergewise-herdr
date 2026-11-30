// Pure: `/state` (plus the last error, the clock and the selection) → what the panel draws.
// Imports nothing from Herdr, so `node --test` can load it. Tones name theme() colors.

import { dashboardUrl } from "./api.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "now" under a minute, then "4m", "1h 5m", "2d". */
export function formatDuration(ms) {
  if (!(ms >= MINUTE)) return "now";
  if (ms >= DAY) return `${Math.floor(ms / DAY)}d`;
  if (ms >= HOUR) {
    const m = Math.floor((ms % HOUR) / MINUTE);
    return m ? `${Math.floor(ms / HOUR)}h ${m}m` : `${Math.floor(ms / HOUR)}h`;
  }
  return `${Math.floor(ms / MINUTE)}m`;
}

const QUEUE_STATUS = {
  requested: ["Requested", "working"],
  due: ["Due", "working"],
  settle: ["Settling", "idle"],
  running: ["Reviewing", "working"],
  reviewed: ["Reviewed", "done"],
  baseline: ["Baseline", "idle"],
  failed: ["Failed", "blocked"],
};

const VERDICT = {
  none: ["No findings", "done"],
  needs_changes: ["Needs changes", "blocked"],
  critical: ["Critical", "blocked"],
};

const REVIEW_STATUS = {
  queued: ["Queued", "idle"],
  running: ["Reviewing", "working"],
  failed: ["Failed", "blocked"],
  stalled: ["Stalled", "blocked"],
  baseline: ["Baseline", "idle"],
  undone: ["Undone", "muted"],
};

function reviewLabel(review) {
  if (review.status === "done") return VERDICT[review.verdict] ?? ["Done", "done"];
  if (String(review.status).startsWith("skipped")) return ["Skipped", "idle"];
  return REVIEW_STATUS[review.status] ?? ["Unknown", "unknown"];
}

const time = (iso) => (iso ? Date.parse(iso) : NaN);
const membersTitle = (review) => review.members.map((m) => m.display_ref).join(", ");

function banner(error, tokenFile) {
  if (!error) return null;
  switch (error.code) {
    case "no-token":
      return {
        tone: "error",
        text: `No API token at ${tokenFile ?? "the token file"}`,
        hint: "Run `mergewise serve` (or `mergewise init`) to create it, or set token_file in config.local.json",
      };
    case "bad-config":
      return { tone: "error", text: error.message, hint: "Fix it in mods/mergewise/config.local.json" };
    case "bad-token":
      return {
        tone: "error",
        text: `The file at ${tokenFile ?? "the token path"} is not a mergewise API token`,
        hint: "A token is one line without spaces or control characters",
      };
    case "bad-state":
      return { tone: "error", text: error.message, hint: "Is api_base_url the mergewise service, and is it up to date?" };
    case "unreachable":
      return { tone: "error", text: error.message, hint: "Is `mergewise serve` running?" };
    case "unauthorized":
      return { tone: "error", text: "Token rejected by mergewise", hint: "Check token_file" };
    default:
      return { tone: "error", text: error.message, hint: null };
  }
}

function service(state, error, now) {
  if (!state) return error ? { label: "Offline", tone: "blocked", detail: "" } : { label: "Connecting…", tone: "unknown", detail: "" };
  const s = state.service;
  if (s.paused) return { label: "Paused", tone: "idle", detail: s.pause_reason ?? "" };
  const next = time(s.next_tick_at);
  const detail = Number.isNaN(next) ? "" : next - now >= MINUTE ? `next check in ${formatDuration(next - now)}` : "next check now";
  return { label: "Running", tone: "done", detail };
}

function running(state, now) {
  const id = state.service.running_review_id;
  if (id == null) return null;
  const review = state.reviews.find((r) => r.id === id);
  if (!review) return { reviewId: id, title: `Review ${id}`, since: "", terminal: null };
  const session = review.session;
  return {
    reviewId: id,
    title: membersTitle(review),
    since: formatDuration(now - time(review.started_at)),
    terminal: session?.kind === "herdr" && session.terminal ? session.terminal : null,
  };
}

function queueRow(row, now, selectedRef) {
  const [statusLabel, tone] = QUEUE_STATUS[row.status] ?? ["Unknown", "unknown"];
  let detail = "";
  if (row.status === "settle") {
    const left = time(row.head_seen_at) + row.settle_s * 1000 - now;
    detail = Number.isNaN(left) ? "" : left >= MINUTE ? `settles in ${formatDuration(left)}` : "settles now";
  }
  return {
    ref: row.ref,
    displayRef: row.display_ref,
    title: row.title,
    author: row.author,
    webUrl: row.web_url,
    status: row.status,
    statusLabel,
    tone,
    detail,
    draft: row.draft,
    selected: row.ref === selectedRef,
    // Review changes (core 6fc3a50): absent fields (an older core) read as never reviewed, unchanged.
    changed: row.changed_since_review === true,
    marker: row.changed_since_review === true ? "new changes" : null,
    reviewedBefore: row.last_reviewed_head != null,
    reviewNowLabel: row.last_reviewed_head != null ? "Full review" : "Review now",
  };
}

function reviewRow(review, now) {
  const [verdictLabel, tone] = reviewLabel(review);
  const at = time(review.finished_at ?? review.started_at);
  return {
    id: review.id,
    verdictLabel,
    tone,
    title: membersTitle(review),
    comments: review.comment_count,
    when: Number.isNaN(at) ? "" : now - at < MINUTE ? "just now" : `${formatDuration(now - at)} ago`,
    error: review.error,
  };
}

function today(state) {
  const t = state?.service?.today;
  if (!t) return null;
  const parts = [`${t.reviewed} reviewed`, `${t.comments} comments`];
  if (t.failed) parts.push(`${t.failed} failed`);
  return { text: `Today: ${parts.join(" · ")}`, failed: t.failed };
}

/** True when `s` has the shape toViewModel reads (the State schema's required parts). */
export function isState(s) {
  return Boolean(
    s &&
      typeof s === "object" &&
      s.service &&
      typeof s.service === "object" &&
      typeof s.service.paused === "boolean" &&
      Array.isArray(s.queue) &&
      Array.isArray(s.reviews) &&
      Array.isArray(s.connections),
  );
}

/** The selected queue item, or null once it has left the queue. Without state (offline) it is kept. */
export function keepSelection(selectedRef, state) {
  if (!selectedRef || !state) return selectedRef;
  return state.queue.some((row) => row.ref === selectedRef) ? selectedRef : null;
}

/** Everything the panel shows. `opts`: {now (ms), selectedRef, error: {code, message} | null, config, tokenFile?}. */
export function toViewModel(state, { now, selectedRef = null, error = null, config, tokenFile = null }) {
  return {
    banner: banner(error, tokenFile),
    service: service(state, error, now),
    today: today(state),
    running: state ? running(state, now) : null,
    queue: state ? state.queue.map((row) => queueRow(row, now, selectedRef)) : [],
    reviews: state ? state.reviews.slice(0, 5).map((r) => reviewRow(r, now)) : [],
    connections: state
      ? state.connections.filter((c) => c.last_error).map((c) => ({ id: c.id, label: c.label, text: c.last_error, tone: "error" }))
      : [],
    // Core 4bf71aa: a connection whose posting is paused (one muted line each, under the header).
    postingPaused: state
      ? state.connections
          .filter((c) => c.paused_reason)
          .map((c) => ({ id: c.id, text: `Posting paused on ${c.label}: ${c.paused_reason}`, tone: "muted" }))
      : [],
    dashboardUrl: dashboardUrl(state, config),
    stale: Boolean(state && error),
    empty: { queue: "Nothing to review", reviews: "No reviews yet" },
  };
}
