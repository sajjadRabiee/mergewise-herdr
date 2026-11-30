// Pure: the API client (over an injected fetch) and palette action → request plans.
// Imports nothing from Herdr, so `node --test` can load it.
import { checkBaseUrl } from "./config.js";

/** An error from the mergewise API: `{error: {code, message}}`, or a transport failure (status 0). */
export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

/** `ref` is opaque: encode it as one path segment, never parse it. */
export const refSegment = (ref) => encodeURIComponent(ref);

/** The token file's text, trimmed; null when absent or blank. */
export function readToken(text) {
  const token = text == null ? "" : String(text).trim();
  return token || null;
}

/** A usable token is one line of printable ASCII: no spaces, CR/LF or other control characters. */
export function isUsableToken(token) {
  return typeof token === "string" && /^[\x21-\x7e]{1,4096}$/.test(token);
}

// A link mergewise may hand to the system: http(s), a host, and no spaces or control characters.
const WEB_LINK = /^https?:\/\/[^\s/?#\x00-\x1f\x7f]+([/?#][^\s\x00-\x1f\x7f]*)?$/i;

/**
 * How to open a link from the API or the config: {command, args}, or {error}. Only http(s) links pass (no
 * file:, app paths or custom schemes), so a value can never start with "-". macOS `open` also gets "--".
 */
export function openerCommand(url, platform) {
  if (typeof url !== "string" || !WEB_LINK.test(url)) {
    return { error: `mergewise only opens http(s) links (got ${String(url).slice(0, 60) || "nothing"})` };
  }
  if (platform === "macos") return { command: "open", args: ["--", url] };
  if (platform === "linux") return { command: "xdg-open", args: [url] }; // xdg-open takes exactly one argument
  return { error: "Opening links is supported on macOS and Linux only" };
}

/**
 * How to show a review's Herdr terminal. Core starts it with `hc run --bg` and no pane, so it is peeked at;
 * a terminal someone gave a pane gets that pane focused (the shipped `agents` mod does the same).
 */
export function focusCommand(terminal, panes) {
  const inPane = (panes ?? []).some((p) => p.terminal === terminal);
  return { name: inPane ? "pane.focus" : "terminal.peek", args: { terminal } };
}

/** The dashboard to open: the mod config's URL overrides the one the service reports. */
export function dashboardUrl(state, config) {
  return config.dashboard_url ?? state?.service?.dashboard_url ?? null;
}

const error = (message) => ({ kind: "error", message });
const post = (path, done, body) => (body ? { kind: "request", method: "POST", path, body, done } : { kind: "request", method: "POST", path, done });

/**
 * What a palette action should do, given the latest `/state`, the selected queue row and the config.
 * Returns {kind: "request" | "log" | "open" | "focus" | "error", ...}.
 */
export function planAction(action, { state, selectedRef, config }) {
  switch (action) {
    case "check-now":
      return post("/check-now", "Checking now");
    case "open-dashboard": {
      const url = dashboardUrl(state, config);
      return url ? { kind: "open", url } : error("mergewise reports no dashboard URL; set dashboard_url in the mod config");
    }
  }
  const known = ["review-now", "review-changes", "toggle-pause", "open-log", "focus-review"];
  if (!known.includes(action)) return error(`Unknown action ${action}`);
  if (!state) return error("No state from mergewise yet");

  switch (action) {
    case "review-now":
    case "review-changes": {
      const row = selectedRef ? state.queue.find((r) => r.ref === selectedRef) : null;
      if (!row) return error("Select a change request in the mergewise panel first");
      const path = `/change-requests/${refSegment(row.ref)}/review-now`;
      if (action === "review-changes") {
        if (row.changed_since_review !== true) return error(`No new changes in ${row.display_ref} since its last review`);
        return post(path, `Review of new changes requested for ${row.display_ref}`, { scope: "changes" });
      }
      // Always explicit: without a body the service picks `changes` for a row reviewed before.
      const what = row.last_reviewed_head != null ? "Full review" : "Review";
      return post(path, `${what} requested for ${row.display_ref}`, { scope: "full" });
    }
    case "toggle-pause":
      return state.service.paused
        ? post("/service/resume", "Resumed")
        : post("/service/pause", "Paused", { reason: "paused from Herdr" });
    case "open-log": {
      const id = state.service.running_review_id ?? state.reviews[0]?.id;
      return id == null ? error("No reviews yet") : { kind: "log", reviewId: id };
    }
    case "focus-review": {
      const id = state.service.running_review_id;
      if (id == null) return error("No review is running");
      const session = state.reviews.find((r) => r.id === id)?.session;
      return session?.kind === "herdr" && session.terminal
        ? { kind: "focus", terminal: session.terminal }
        : error("The running review is not in a Herdr terminal");
    }
  }
}

/** How long one request (answer and body) may take. */
export const REQUEST_TIMEOUT_MS = 10_000;

/**
 * A small client for `/api/v1`. `fetch` is Herdr's (or a fake): `{status, ok, text()}`. `sleep(ms) -> Promise`
 * bounds every request at REQUEST_TIMEOUT_MS (the runtime has no setTimeout or AbortController guarantee);
 * without it nothing times out.
 */
export function createClient({ baseUrl, token, fetch, sleep = null }) {
  const refused = checkBaseUrl(baseUrl);
  if (refused) throw new Error(refused);
  const timedOut = () => new ApiError(0, "timeout", `mergewise did not answer within ${REQUEST_TIMEOUT_MS / 1000} s`);
  function send(method, path, body) {
    const request = sendOnce(method, path, body);
    if (!sleep) return request;
    return Promise.race([
      request,
      sleep(REQUEST_TIMEOUT_MS).then(() => {
        throw timedOut();
      }),
    ]);
  }

  async function sendOnce(method, path, body) {
    const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
    const options = { method, headers };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    let response;
    try {
      response = await fetch(baseUrl + path, options);
    } catch {
      throw new ApiError(0, "unreachable", `Can't reach mergewise at ${baseUrl}`);
    }
    const text = await response.text();
    if (response.status >= 200 && response.status < 300) return text;
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {}
    const e = parsed?.error;
    if (e && typeof e.code === "string" && typeof e.message === "string") throw new ApiError(response.status, e.code, e.message);
    const detail = text.trim().slice(0, 200);
    throw new ApiError(response.status, `http-${response.status}`, `mergewise answered ${response.status}${detail ? `: ${detail}` : ""}`);
  }
  const json = (text) => (text.trim() ? JSON.parse(text) : null);
  return {
    get: async (path) => json(await send("GET", path)),
    getText: (path) => send("GET", path),
    post: async (path, body) => json(await send("POST", path, body)),
  };
}
