# mergewise Herdr mod Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Herdr app mod that shows the local mergewise service (status, queue, running review, recent verdicts) and offers palette actions (Check now, Review now, Open dashboard, Open review log, Pause/Resume), talking to the core only through `/api/v1`.

**Architecture:** A thin, untested `main.js` View (the humble object) wires Herdr's runtime (`fetch`, `net`, `readTextFile`, `exec`, timers, `nextCommand`) to pure ES modules that hold every decision: config merge, palette action → HTTP request, `/state` → view model, SSE parsing and backoff. The pure modules import nothing from `herdr` or `gpui-kit`, so `node --test` runs them directly. Live updates come from `/events` over a raw `net` socket (Herdr's `fetch` cannot stream), used only as a "re-fetch `/state` now" trigger, with a slow safety poll; both stop while the window is hidden.

**Tech Stack:** Plain JavaScript (ES modules), Herdr app 0.1.18 mod runtime (gpui-kit / gpui-shell 0.7.1), Node ≥ 20 `node:test` for tests. No dependencies.

**Spec:** core repo `docs/superpowers/specs/2026-11-30-open-source-split-design.md` (§1, §2, §6, §8) and the contract `api/openapi.yaml` in the core repo (read-only). Herdr's guide: `~/.config/herdr-app/AGENTS.md`, `herdr.d.ts`, `gpui-kit.d.ts`.

## Global Constraints

- The mod talks to the core **only** through the versioned HTTP API `/api/v1`; it never touches the DB, keyring or code hosts.
- Auth: `Authorization: Bearer <token>`, token read from the token file named in the mod config. Never log, render or store the token anywhere else.
- `{ref}` is opaque: copy `ref` from a response, URL-encode it as one segment (`gl-1:acme/api:12` → `gl-1%3Aacme%2Fapi%3A12`); show `display_ref` to people. Never parse refs.
- Errors are `{"error": {"code", "message"}}`; show `message`. 202 / 204 responses have no body.
- Layout: `mods/mergewise/{main.js,mod.json}`; `mod.json` uses `"place": "none"` (no auto-docking into the person's layout).
- Uses `theme()` colors only; no redraw timers for animation (`.frames` / `.loop` instead); network loops guarded with `checking()`; polling and streaming stop while `window()?.visible` is false.
- Repo content: MIT, "mergewise contributors"; no private names, hostnames, home paths or real tokens; examples use acme/alice/bob. Never commit `gpui-kit.d.ts`, `jsconfig.json` or `config.local.json` (gitignored).
- Development runs against `mergewise dev-stub --port 8777` (any bearer token works; `/events` sends one burst and closes).
- Done only when `herdr-app check` passes and `herdr-app shot` shows the mod rendering.

## Review Focus

1. **Token file missing or empty** (core not initialised): the panel shows "No API token at <path>" and the config hint, not a blank panel or a thrown error. → Task 3 (`toViewModel` error input) and Task 2 (`readToken` returns null for blank text).
2. **Service unreachable** (core not running, wrong port): "Can't reach mergewise at <url>" with the last-good data dimmed if there was any; the SSE loop backs off 5 s → 60 s instead of spinning. → Task 2 (`request` maps a rejected fetch), Task 4 (`nextBackoff`).
3. **Wrong token (401) or a 409 on an action**: the toast shows the server's `error.message`, not "[object Object]" or a JSON dump. → Task 2 (`request` error mapping).
4. **Refs with `/` and `:` in them**: Review now posts to `/change-requests/gl-1%3Aacme%2Fapi%3A12/review-now`. → Task 2.
5. **Empty or partial state** (no connections, empty queue, no reviews, an unknown status string, a connection with `last_error`): friendly empty lines, `unknown` tone fallback, a warning row per failing connection. → Task 3.

---

## File Structure

| File | Responsibility |
|---|---|
| `mods/mergewise/mod.json` | Title, `place: none`, overlay size, palette entries |
| `mods/mergewise/config.json` | Committed defaults (real service: port 8766) |
| `mods/mergewise/config.local.json` | Gitignored personal override (e.g. the stub on 8777) |
| `mods/mergewise/config.js` | Pure: merge defaults ← file ← local ← props, expand `~` |
| `mods/mergewise/api.js` | Pure: encode refs, palette action → request plan, HTTP client over an injected `fetch` |
| `mods/mergewise/viewmodel.js` | Pure: `/state` (+ error, now, selection) → what the panel draws |
| `mods/mergewise/sse.js` | Pure: SSE line parser, HTTP response-head splitter, request builder, backoff |
| `mods/mergewise/stream.js` | Runtime: `/events` over `net`, calls back on each event |
| `mods/mergewise/main.js` | Runtime: the View (panel and log view), timers, palette commands |
| `tests/*.test.js` | `node --test` for the pure modules plus a scrub check |
| `README.md` | What it is, install (symlink), config, palette, development |

---

### Task 1: Config loading

**Files:**
- Create: `mods/mergewise/config.js`, `mods/mergewise/config.json`
- Test: `tests/config.test.js`

**Interfaces:**
- Produces: `DEFAULTS` = `{ api_base_url: "http://127.0.0.1:8766/api/v1", token_file: null, dashboard_url: null, poll_s: 60 }`; `resolveTokenFile(config: Config, env: {MERGEWISE_HOME?: string, XDG_CONFIG_HOME?: string}, home: string) -> string` (lead's rule: `config.token_file` (with `~` expanded) if set, else `$MERGEWISE_HOME/api-token` if non-empty, else `$XDG_CONFIG_HOME/mergewise/api-token` if non-empty, else `<home>/.config/mergewise/api-token`; trailing `/` on the env dirs tolerated); `mergeConfig(...layers: (object|null|undefined)[]) -> Config` (later layers win, `null`/`undefined` layers and keys with value `undefined` skipped, unknown keys dropped, trailing `/` stripped from `api_base_url`, `poll_s` clamped to 15..600); `expandHome(path: string, home: string) -> string` (`~` and `~/x` only); `parseConfigText(text: string|null) -> object|null` (null on absent or invalid JSON, never throws).

- [ ] **Step 1: Write the failing tests** — `tests/config.test.js`:
  - `mergeConfig()` deep-equals `DEFAULTS`.
  - `mergeConfig(DEFAULTS, {api_base_url: "http://127.0.0.1:8777/api/v1/"}, {token_file: "/tmp/t"}).api_base_url === "http://127.0.0.1:8777/api/v1"` and `.token_file === "/tmp/t"`.
  - a layer `{evil: 1}` → result has no `evil`; `{poll_s: 1}` → 15; `{poll_s: 9999}` → 600.
  - `expandHome("~/.config/mergewise/api-token", "/home/alice") === "/home/alice/.config/mergewise/api-token"`; `expandHome("~", "/home/alice") === "/home/alice"`; `expandHome("/etc/x", "/home/alice") === "/etc/x"`.
  - `parseConfigText("{bad") === null`, `parseConfigText(null) === null`, `parseConfigText('{"poll_s":30}')` deep-equals `{poll_s: 30}`.
  - `resolveTokenFile`: config `"~/t"` wins over env → `"/home/alice/t"`; `{MERGEWISE_HOME: "/srv/mw/"}` → `"/srv/mw/api-token"`; `{MERGEWISE_HOME: "", XDG_CONFIG_HOME: "/home/alice/.xdg"}` → `"/home/alice/.xdg/mergewise/api-token"`; `{}` → `"/home/alice/.config/mergewise/api-token"`.
- [ ] **Step 2: Run** `node --test tests/config.test.js` — Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `config.js` per Interfaces; write `config.json` with exactly `DEFAULTS`.
- [ ] **Step 4: Run** `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: mod config with defaults and local override`.

### Task 2: API client and palette actions

**Files:**
- Create: `mods/mergewise/api.js`
- Test: `tests/api.test.js`

**Interfaces:**
- Consumes: `Config` from Task 1.
- Produces:
  - `refSegment(ref: string) -> string` = `encodeURIComponent(ref)`.
  - `readToken(text: string|null) -> string|null` (trimmed; null when null/blank).
  - `planAction(action: string, ctx: { state: State|null, selectedRef: string|null, config: Config }) -> Plan` where `Plan` is one of
    `{kind: "request", method: "POST", path: string, body?: object, done: string}` (`done` = toast text on success),
    `{kind: "log", reviewId: number}`, `{kind: "open", url: string}`, `{kind: "focus", terminal: string}`, `{kind: "error", message: string}`.
    Actions: `check-now` → `POST /check-now` ("Checking now"); `review-now` → `POST /change-requests/<seg>/review-now` ("Review requested for <display_ref>"), error `"Select a change request in the mergewise panel first"` when no selection or the ref is not in `state.queue`; `toggle-pause` → `POST /service/resume` when `state.service.paused`, else `POST /service/pause` with body `{reason: "paused from Herdr"}`; error `"No state from mergewise yet"` when `state` is null; `open-log` → `{kind:"log", reviewId}` from `state.service.running_review_id`, else the first (newest) `state.reviews[0].id`, else error `"No reviews yet"`; `open-dashboard` → `{kind:"open", url}` with `url = config.dashboard_url ?? state?.service?.dashboard_url ?? null` (exported as `dashboardUrl(state, config)`), error `"mergewise reports no dashboard URL; set dashboard_url in the mod config"` when null; `focus-review` → `{kind:"focus", terminal}` from the review with id `state.service.running_review_id` when its `session?.kind === "herdr"` and `session.terminal`, error `"No review is running"` when none runs, `"The running review is not in a Herdr terminal"` otherwise; unknown action → error `"Unknown action <name>"`.
  - `createClient({ baseUrl: string, token: string, fetch: Function }) -> { get(path) -> Promise<any>, getText(path) -> Promise<string>, post(path, body?) -> Promise<any|null> }`. Sends `Authorization: Bearer <token>`, `Content-Type: application/json` when there is a body. Throws `ApiError {status: number, code: string, message: string}`: from `{error:{code,message}}` bodies; `status 0, code "unreachable", message "Can't reach mergewise at <baseUrl>"` when fetch rejects; `code "http-<status>"` with the status text when the body is not the error shape. `post` returns `null` for 202/204 or an empty body.

- [ ] **Step 1: Write the failing tests** — `tests/api.test.js` with the `/state` example from `openapi.yaml` as a fixture in `tests/fixtures/state.json` (copied verbatim; it is acme/alice/bob data):
  - `refSegment("gl-1:acme/api:12") === "gl-1%3Aacme%2Fapi%3A12"`.
  - `planAction("review-now", {state, selectedRef: "gh-2:acme/cli:7", config})` → `{kind:"request", method:"POST", path:"/change-requests/gh-2%3Aacme%2Fcli%3A7/review-now", done:"Review requested for acme/cli#7"}`; with `selectedRef: null` → error kind; with a ref not in the queue → error kind.
  - `toggle-pause` with `paused:false` → path `/service/pause`, body `{reason:"paused from Herdr"}`; with `paused:true` → `/service/resume`.
  - `open-log` → `{kind:"log", reviewId: 42}` (running); with `running_review_id: null` → 42 still (newest review); with no reviews and none running → error.
  - `open-dashboard`: config `dashboard_url: "http://localhost:5173"` → open that URL even when state reports `"http://127.0.0.1:8766/"`; config null + state `"http://127.0.0.1:8766/"` → open the state's; both null (or state null) → error message as above.
  - `focus-review`: fixture review 42 given `session: {kind: "herdr", terminal: "t7"}` → `{kind:"focus", terminal:"t7"}`; `session: {kind: "headless", terminal: null}` or no `session` → "not in a Herdr terminal" error; `running_review_id: null` → "No review is running".
  - client with a fake fetch: request carries `Authorization: Bearer tok` to `http://127.0.0.1:8777/api/v1/state`; 401 body `{error:{code:"unauthorized",message:"missing or invalid bearer token"}}` → rejects with `ApiError` `{status:401, code:"unauthorized", message:"missing or invalid bearer token"}`; fetch rejecting → `{status:0, code:"unreachable"}`; 202 with `""` → `post` resolves `null`; 500 with `"boom"` → `code:"http-500"`.
  - `readToken("  abc\n") === "abc"`, `readToken("  ") === null`, `readToken(null) === null`.
- [ ] **Step 2: Run** `node --test tests/api.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** `api.js` per Interfaces. The fetch shim is Herdr's (`{status, ok, text()}`); read the body with `text()` once and `JSON.parse` it only when non-empty.
- [ ] **Step 4: Run** `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: api client and palette action plans`.

### Task 3: State → view model

**Files:**
- Create: `mods/mergewise/viewmodel.js`
- Test: `tests/viewmodel.test.js`

**Interfaces:**
- Consumes: the `State` shape from `openapi.yaml`.
- Produces: `toViewModel(state: State|null, opts: { now: number /* ms */, selectedRef: string|null, error: {code, message}|null, config: Config }) -> VM`:
  ```
  VM = {
    banner: null | { tone: "error"|"warning", text: string, hint: string|null },
    service: { label: "Running"|"Paused"|"Connecting…"|"Offline", tone: Tone, detail: string },  // detail: "next check in 3m" | "next check now" | pause_reason | ""
    running: null | { reviewId: number, title: string /* display_refs joined ", " */, since: string /* "13m" */, terminal: string|null /* session.terminal when session.kind === "herdr" */ },
    dashboardUrl: string|null,   // dashboardUrl(state, config) from Task 2; null hides the Open dashboard button
    queue: [{ ref, displayRef, title, author, status, statusLabel, tone, detail /* "settles in 4m" | "" */, draft, selected }],
    reviews: [{ id, verdictLabel, tone, title, comments, when /* "1h ago" */, error }],   // at most 5
    connections: [{ id, label, text, tone: "error" }],   // only connections with last_error
    stale: boolean,   // state is shown but the last refresh failed
    empty: { queue: "Nothing to review", reviews: "No reviews yet" }
  }
  Tone = "working"|"blocked"|"done"|"idle"|"unknown"   // names of theme() colors
  ```
  Also `formatDuration(ms: number) -> string` ("now" < 60 s, "4m", "1h 5m", "2d").
- Mapping (decided here): queue status → label/tone: `requested` "Requested"/working, `due` "Due"/working, `settle` "Settling"/idle, `running` "Reviewing"/working, `reviewed` "Reviewed"/done, `baseline` "Baseline"/idle, `failed` "Failed"/blocked, anything else "Unknown"/unknown. Settle detail = `head_seen_at + settle_s − now`, only for `settle`, "settles now" when ≤ 0. Review verdict → `none` "No findings"/done, `needs_changes` "Needs changes"/blocked, `critical` "Critical"/blocked; status `running` "Reviewing"/working, `failed`/`stalled` "Failed"/"Stalled" blocked, `skipped-*` "Skipped"/idle, `queued` "Queued"/idle. Error input: `code "no-token"` → banner error "No API token at <token_file>", hint "Run mergewise once, or set token_file in config.local.json"; `unreachable` → banner error with the message, hint "Is `mergewise serve` running?"; `unauthorized` → banner error "Token rejected by mergewise", hint "Check token_file"; others → banner error with message. Service label: no state and an error → "Offline"; no state and no error → "Connecting…"; paused → "Paused" (idle); else "Running" (done).

- [ ] **Step 1: Write the failing tests** — `tests/viewmodel.test.js`, fixture `tests/fixtures/state.json`, `now = Date.parse("2026-11-30T10:05:00Z")`:
  - Running: `vm.running` deep-equals `{reviewId: 42, title: "acme/api!12, acme/web!31", since: "13m", terminal: null}`; with review 42 given `session: {kind:"herdr", terminal:"t7"}` → `terminal: "t7"`.
  - `dashboardUrl`: null with the fixture and default config; `"http://localhost:5173"` with that config value.
  - Queue: two rows; row `gh-2:acme/cli:7` has `statusLabel "Settling"`, `tone "idle"`, `detail "settles in 3m"` (09:58:30 + 600 s − 10:05:00 = 3.5 min → "3m"); with `selectedRef: "gh-2:acme/cli:7"` it has `selected: true`, the other `false`.
  - Reviews: row 41 `verdictLabel "Needs changes"`, `tone "blocked"`, `comments 2`, `title "acme/cli#5"`.
  - Service: `label "Running"`, `detail "next check now"` (next_tick_at equals now; 3 min later it would be "next check in 3m"); paused fixture with `pause_reason: "on holiday"` → `label "Paused"`, `detail "on holiday"`.
  - Unknown queue status `"weird"` → `statusLabel "Unknown"`, `tone "unknown"`.
  - A connection with `last_error: "token-expired"` → `connections` has `{id:"gl-1", label:"Work GitLab", text:"token-expired", tone:"error"}`.
  - `toViewModel(null, {error:{code:"no-token"}, config})` → `service.label "Offline"`, banner text contains the token path, `queue` `[]`.
  - `toViewModel(state, {error:{code:"unreachable", message:"Can't reach mergewise at http://127.0.0.1:8777/api/v1"}})` → `stale: true`, banner present, queue still 2 rows.
  - Empty state (`queue: [], reviews: [], connections: []`) → `running null`, `queue []`, `reviews []`.
  - `formatDuration(30_000) === "now"`, `(4*60_000) === "4m"`, `(65*60_000) === "1h 5m"`, `(49*3600_000) === "2d"`.
- [ ] **Step 2: Run** `node --test tests/viewmodel.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** `viewmodel.js` per Interfaces and the mapping above.
- [ ] **Step 4: Run** `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: state to view model`.

### Task 4: SSE parsing and backoff

**Files:**
- Create: `mods/mergewise/sse.js`
- Test: `tests/sse.test.js`

**Interfaces:**
- Produces:
  - `createSseParser() -> { feed(text: string) -> {event: string, data: any}[] }` — handles chunks split anywhere (mid-line, mid-`\r\n`), `\n` or `\r\n`, comment lines (`: ping`) ignored, `event:` defaults to `"message"`, multiple `data:` lines joined with `\n`, data parsed as JSON when it parses, else the raw string.
  - `splitResponseHead(buffer: string) -> null | { status: number, chunked: boolean, rest: string }` — null until `\r\n\r\n` arrives.
  - `createChunkDecoder() -> { feed(text) -> string }` for `Transfer-Encoding: chunked` (the real service may use it; the stub does not).
  - `eventsRequest({ host: string, port: number, path: string, token: string }) -> string` — `GET <path> HTTP/1.1`, `Host: <host>:<port>`, `Accept: text/event-stream`, `Authorization: Bearer <token>`, `Cache-Control: no-cache`, blank line.
  - `parseBaseUrl(url: string) -> { host, port, basePath }` (port defaults to 80; only `http:` — https is refused with an Error, the service binds 127.0.0.1 only).
  - `nextBackoff(prevMs: number|null) -> number` — null → 5000, then doubles, capped at 60000.

- [ ] **Step 1: Write the failing tests** — `tests/sse.test.js`:
  - The four-event example from `openapi.yaml` `/events`, fed in 7-character chunks → 4 events; the second is `{event: "review-started", data: {review_id: 42, refs: ["gl-1:acme/api:12","gl-1:acme/web:31"]}}`.
  - `": ping\n\n"` → `[]`; `"data: a\ndata: b\n\n"` → `[{event:"message", data:"a\nb"}]`; `\r\n` line endings parse the same.
  - `splitResponseHead("HTTP/1.0 200 OK\r\nContent-Type: text/event-stream\r\n\r\nevent: tick\n")` → `{status: 200, chunked: false, rest: "event: tick\n"}`; partial head → null; `Transfer-Encoding: chunked` → `chunked: true`.
  - chunk decoder: `"5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n"` fed in two halves → `"hello world"`.
  - `eventsRequest({host:"127.0.0.1", port:8777, path:"/api/v1/events", token:"t"})` starts with `"GET /api/v1/events HTTP/1.1\r\n"`, contains `"Host: 127.0.0.1:8777\r\n"` and `"Authorization: Bearer t\r\n"`, ends with `"\r\n\r\n"`.
  - `parseBaseUrl("http://127.0.0.1:8777/api/v1")` → `{host:"127.0.0.1", port:8777, basePath:"/api/v1"}`; `https://…` throws.
  - `nextBackoff(null) === 5000`, `nextBackoff(5000) === 10000`, `nextBackoff(40000) === 60000`, `nextBackoff(60000) === 60000`.
- [ ] **Step 2: Run** `node --test tests/sse.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** `sse.js` per Interfaces (no `URL` global assumptions beyond what Node and gpui-shell both have; a small regex for `parseBaseUrl` is fine).
- [ ] **Step 4: Run** `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: sse parser, http head and backoff helpers`.

### Task 5: The panel (main.js, mod.json) against the stub

**Files:**
- Create: `mods/mergewise/main.js`, `mods/mergewise/mod.json`, `mods/mergewise/config.local.json` (gitignored: `{"api_base_url": "http://127.0.0.1:8777/api/v1", "token_file": "<scratch token file>"}`)

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces: palette commands `mergewise.check-now`, `mergewise.review-now`, `mergewise.open-dashboard`, `mergewise.open-log`, `mergewise.toggle-pause`; a log view when `props().view === "log"` with `props().review_id`.

`mod.json`:
```json
{ "place": "none", "title": "mergewise",
  "overlay": { "kind": "window", "width": 440, "height": 0.7 },
  "palette": [
    { "title": "mergewise: Show panel", "command": "mod.open", "args": { "name": "mergewise" }, "group": "mergewise", "words": "review mr pr queue" },
    { "title": "mergewise: Check now", "command": "mergewise.check-now", "group": "mergewise", "words": "tick poll" },
    { "title": "mergewise: Review now (selected)", "command": "mergewise.review-now", "group": "mergewise", "words": "review mr pr" },
    { "title": "mergewise: Open dashboard", "command": "mergewise.open-dashboard", "group": "mergewise", "words": "browser web" },
    { "title": "mergewise: Open review log", "command": "mergewise.open-log", "group": "mergewise", "words": "log output" },
    { "title": "mergewise: Focus running review", "command": "mergewise.focus-review", "group": "mergewise", "words": "terminal tab agent" },
    { "title": "mergewise: Pause / Resume", "command": "mergewise.toggle-pause", "group": "mergewise", "words": "stop start" } ] }
```

- [ ] **Step 1: Start the stub** in a background hc terminal: `hc run --bg --name mergewise-stub --cwd <core repo> -- uv run mergewise dev-stub --port 8777`; confirm with `curl -s http://127.0.0.1:8777/api/v1/health` → `{"version": "0.1.0", "api": "v1", ...}`. Write a dummy token (`dev-token`) to a file in the session scratchpad; confirm `readTextFile` can read it during the first check (else use a gitignored file in the repo).
- [ ] **Step 2: Implement `main.js`** — `export default class Mergewise extends View`:
  - `init(props, cx)`: load config (`config.json` ← `config.local.json` ← props via `readTextFile(appHome() + "/mods/mergewise/…")`), read token; `if (checking()) return;` before any network; start `refresh` (GET `/state` → `this.state`, clear `this.error`, `cx.notify()`), start the stream (Task 6; until then the safety poll), start `cx.timer.every(config.poll_s*1000)` that refreshes only when `window()?.visible !== false` and otherwise marks `this.sleeping = true`; `render` restarts the stream and refreshes when `this.sleeping` and the window is visible again.
  - Token path: unless `checking()`, read `MERGEWISE_HOME` and `XDG_CONFIG_HOME` once with `exec("/bin/sh", ["-c", "printf '%s\\n%s' \"$MERGEWISE_HOME\" \"$XDG_CONFIG_HOME\""])` (the runtime has no `process.env`; `exec` runs with the person's real environment) and pass them to `resolveTokenFile(config, env, home())`.
  - Command loop: `cx.spawn` over `nextCommand()`; `focus` plans run `run("agent.focus", {terminal})`; for each, `planAction(...)` → `request` posts then toasts `done` (`notify({title:"mergewise", body, level:"success"})`) and refreshes; `log` opens `openOverlay({mod:"mergewise", kind:"window", key:"mergewise-log", width:640, height:0.6, props:{view:"log", review_id}})`; `open` runs `exec("open" | "xdg-open", [url])` by `window()?.platform` (`start` is not needed: Windows is out of scope); `error` toasts with `level:"warning"`; an `ApiError` toasts its `message` with `level:"error"`. Ignore the `"focus"` command.
  - `render`: `toViewModel(this.state, {now: Date.now(), selectedRef, error, config})` drawn as: header row (dot in service tone + label + detail, small buttons Check now / Pause-Resume / Dashboard — the last only when `vm.dashboardUrl`), optional banner, Running card (`.loop("opacity", …)` on its dot, not a timer; a "Focus" button when `running.terminal`), Queue list (click a row selects it; a "Review now" button on the selected row; click on the title opens `web_url` with the same `exec`), Recent verdicts (click opens that review's log overlay), connection warnings. All colors from `theme()` with tones mapped to `t.working/t.blocked/t.done/t.idle/t.unknown`; `.overflow_y_scrollbar()` on the body; `.id(...)` on every clickable.
  - Log view (`props().view === "log"`): header with "Review <id> log" and a close button (`closeOverlay(props().overlay)`, stop propagation on mouse down), body = `getText("/reviews/<id>/log")` in a monospace, selectable, scrollable text area; error banner on failure.
- [ ] **Step 3: Symlink and check**: `ln -s <repo>/mods/mergewise ~/.config/herdr-app/mods/mergewise`; `herdr-app check ~/.config/herdr-app/mods/mergewise` — Expected: exit 0; then `herdr-app status` shows no `errors` for mergewise; `git status` shows no `gpui-kit.d.ts`/`jsconfig.json`/`config.local.json`.
- [ ] **Step 4: Live check**: `herdr-app do mod.open --name mergewise`; `herdr-app shot <scratch>/panel.png`; look at the picture: header "Running", the running review "acme/api!12, acme/web!31", two queue rows, verdict "Needs changes". Run `herdr-app do mergewise.check-now` (or the palette) and confirm the success toast in a second shot; run `mergewise.open-log` and confirm the log window shows the stub's log text. Close the overlays (`herdr-app do overlay.close`).
- [ ] **Step 5: Run** `npm test` — Expected: PASS. **Commit** `feat: mergewise panel, palette actions and log view`.

### Task 6: Live updates over /events

**Files:**
- Create: `mods/mergewise/stream.js`
- Modify: `mods/mergewise/main.js` (start/stop the stream)

**Interfaces:**
- Consumes: `parseBaseUrl`, `eventsRequest`, `splitResponseHead`, `createChunkDecoder`, `createSseParser`, `nextBackoff` (Task 4).
- Produces: `openEventStream({ baseUrl, token, onEvent(evt), onStatus(status: "open"|"closed"|"unsupported", detail) }) -> { close() }` using `import net from "net"`; reads with `socket.read()` until null, then reports `closed`. A non-200 head reports `closed` with the status. If `import("net")` or `net.connect` throws a capability error, reports `unsupported` once.

- [ ] **Step 1: Spike** — in the live app (not in `check`), confirm `net.connect("127.0.0.1", 8777)` works from the mod and the stub's `/events` burst arrives (log the event names with `console.log`, read them in `herdr-app status` or the console). If `net` is not granted: keep the safety poll (Task 5), set `poll_s` default stays 60 but poll at 15 s while visible, and report it to the lead (`hc send t1z`) before going on.
- [ ] **Step 2: Implement** `stream.js` and wire it in `main.js`: on any event (`state-changed`, `review-started`, `review-finished`, `tick`) refresh `/state` (coalesce: one in-flight refresh at a time, one queued); on `closed` reconnect after `nextBackoff(prev)` via `cx.timer` (reset to null after a stream that delivered at least one event); stop and `close()` when the window turns invisible and in `close(cx)`; `if (checking()) return;` before connecting.
- [ ] **Step 3: Verify live**: reload (save), confirm in a shot the panel still renders; confirm with the stub that reconnects back off (stub log is quiet, so count connects with `console.log` and check they are ≥ 5 s apart, then remove the log line).
- [ ] **Step 4: Run** `herdr-app check …` (exit 0) and `npm test` (PASS). **Commit** `feat: live refresh from /events with backoff`.

### Task 7: README, scrub check, final verification

**Files:**
- Create: `README.md`, `tests/scrub.test.js`

- [ ] **Step 1: Write `tests/scrub.test.js`**: list `git ls-files`, read each text file, fail on any banned word (built from fragments at run time so the test file itself does not contain them: the employer, its internal frameworks and services, the owner's name, `/` + `Users` + `/`, and token-looking strings `glpat-` / `ghp_` / `github_pat_` followed by 20+ word characters). Run `npm test` — Expected: PASS.
- [ ] **Step 2: Write `README.md`**: what it shows (one paragraph and a `docs/preview.png` placeholder link only if a screenshot is committed — screenshots are gitignored, so leave it out), requirements (Herdr app ≥ 0.1.18, a running mergewise ≥ 0.1.0), install (`git clone …; ln -s "$PWD/mods/mergewise" ~/.config/herdr-app/mods/mergewise; herdr-app check ~/.config/herdr-app/mods/mergewise`), showing it (palette "mergewise: Show panel", or add a block `{ "id": "mergewise", "type": "block", "content": { "mod": "mergewise" } }` to a personal layout, or `pane.split {direction: "right", mod: "mergewise"}`), config keys and `config.local.json` (with the dev-stub example on 8777), palette actions and that they need a shown panel, development (`npm test`, the stub), uninstall (remove the symlink).
- [ ] **Step 3: Final verification**: `npm test` PASS; `herdr-app check ~/.config/herdr-app/mods/mergewise` exit 0; `herdr-app status` no mergewise errors; `herdr-app do mod.open --name mergewise` + `herdr-app shot` and look at it; close the overlay; `git status` clean apart from ignored files.
- [ ] **Step 4: Commit** `docs: readme and scrub check`; kill and remove the stub terminal (`hc kill <t>; hc rm <t>`); report to the lead with `hc send t1z`.

## Lead's answers (2026-11-30, folded into the tasks above)

1. **Display:** keep `place: none` and the palette overlay; do not touch the layout. A permanent block waits on the person's decision.
2. **Focus the review's terminal:** core adds `ReviewRow.session {kind: "herdr" | "headless", terminal}` (with `ServiceStatus.running_review_id`, already in the contract). Build against it now, tolerating its absence until the contract commit lands; focus with `agent.focus {terminal}`.
3. **Dashboard URL:** core adds nullable `ServiceStatus.dashboard_url`; the mod config's `dashboard_url` only overrides it; when both are null the Open dashboard button is hidden. Palette entries in `mod.json` are static, so the palette entry stays and explains instead.
4. **Token file:** `$MERGEWISE_HOME/api-token`, else `$XDG_CONFIG_HOME/mergewise/api-token`, else `~/.config/mergewise/api-token` (core uses the same rule on macOS). The mod config's `token_file` overrides it.
