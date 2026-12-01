# mergewise

A floating window over your workspace that shows your local mergewise code-review service at a glance: whether it
is running or paused and when it checks next, the review running now, the merge requests and pull requests waiting
for review with their status, and the last five reviews with their verdicts. You open it from the command palette,
click a queue row to open it in the browser or ask for a review, and jump to the Herdr terminal a review runs in.
It needs the [mergewise](https://github.com/sajjadRabiee/mergewise) service running on this machine
(`mergewise serve`). It reaches the network only to talk to that service on loopback (`127.0.0.1`, `localhost`
or `[::1]`), runs programs (`open` or `xdg-open` for http(s) links, `/bin/sh` to read two environment variables),
and reads one file outside its own folder: the service's API token.

![mergewise](preview.png)

## What you see

One window overlay, 460px wide and 70% of the Herdr window's height, opened and closed by the palette entry
**mergewise: Show panel**. It places nothing in your layout (`"place": "none"`). Every color comes from `theme()`,
so it follows the light or dark Herdr theme; the samples below name the theme roles. Base type is 12.5px in the
`foreground` color on `surface`, with 12px padding and 6px gaps.

From top to bottom:

1. **Header row.** A 7px round status dot, **mergewise** (semibold), the service state (`muted`), then `live` or
   `polling` (11px, `dim`). On the right, small bordered buttons (11.5px, 5px radius, `border` color, `hover`
   background): **Check now**, **Pause** or **Resume**, **Dashboard** (only when a dashboard URL is known) and
   **×** (closes the window).
2. **Detail line** (11.5px, `dim`): `next check in 4m` or `next check now` (or the pause reason), then
   `Today: 3 reviewed · 7 comments`; with `· 1 failed` added, the whole Today text turns `blocked`.
3. **Posting paused** lines, one per connection whose posting is paused: `Posting paused on <label>: <reason>`
   (11.5px, `muted`).
4. **Banner**, only on a problem: a bordered box (`blocked` border, 6px radius) with the message in `blocked` and a
   hint in `muted`, for example `No API token at ~/.config/mergewise/api-token` / `Run mergewise serve (or
   mergewise init) to create it, or set token_file in config.local.json`.
5. **A scrolling body** with uppercase section titles (11px, semibold, `dim`):
   - **RUNNING** (only while a review runs): a `raised` card, 6px radius, with a pulsing `working` dot, the change
     requests under review (`acme/api!12, acme/web!31`), `Review 42 · running 3h 6m`, and **Log** and **Focus**
     buttons (Focus only when the review runs in a Herdr terminal).
   - **QUEUE (n)**: one two-line row per change request. Line one: the status in a 64px column (11px, its tone
     color), the reference (`acme/api!12`, semibold), the title (`muted`, truncated, `Draft: ` in front of drafts),
     and a `new changes` marker (10.5px, `accent` text and border) when there are commits since its last review.
     Line two, indented 72px (11.5px, `dim`): the author and `settles in 4m` / `settles now`, then the row's
     buttons on the right. Empty: `Nothing to review`.
   - **RECENT**: the last five reviews, one line each: the verdict in a 92px column (11px, its tone color), the
     change requests, and `2 comments · 4h 37m ago` (11.5px, `dim`). Empty: `No reviews yet`.
   - **CONNECTIONS** (only when one failed): a `blocked` dot, the connection label and its last error in `blocked`.

A second window, the **review log**, opens at 640px by 60% height: a title row `Review 42 log` with **×**, and the
log text in a monospace block (the Herdr font setting, else JetBrains Mono, 12px) on `background`, scrolling.

## How it behaves

- **Statuses and their tones.** Service: `Running` (`done`), `Paused` (`idle`), `Connecting…` (`unknown`),
  `Offline` (`blocked`). Queue: `Requested`, `Due` and `Reviewing` are working (`working`); `Settling` and
  `Baseline` are idle (`idle`); `Reviewed` is done (`done`); `Failed` is blocked (`blocked`). Recent reviews:
  `No findings` (`done`), `Needs changes` and `Critical` (`blocked`), `Reviewing` (`working`), `Queued`,
  `Baseline` and `Skipped` (`idle`), `Failed` and `Stalled` (`blocked`), `Undone` (`muted`). Anything unknown reads
  `Unknown` in `unknown`.
- **What moves.** The running card's dot pulses (opacity 0.35 to 1 every 1.2 s). Durations count on each redraw.
  When the last read failed but an earlier one worked, the body dims to 55% under the banner.
- **Clicks.** A queue row selects or deselects it (`selected` background; `hover` on hover). A selected row shows
  **Open** (opens its web page) and **Review now**, which reads **Full review** once the item was reviewed before
  and asks for a review of the whole change. A row with new changes always shows **Review changes**, which reviews
  only what changed since the last review. A recent review opens its log. **Log** opens the running review's log;
  **Focus** shows its terminal. **Check now**, **Pause**/**Resume** and **Dashboard** do what they say. Every
  request answers with a notification (`Review requested for acme/api!12`, or the service's error message).
- **Palette.** `mergewise: Show panel`, `Check now`, `Review now (selected)`, `Review changes (selected)`,
  `Open dashboard`, `Open review log`, `Focus running review`, `Pause / Resume`. All but Show panel are handled by
  the open panel; with it closed they do nothing. No keys are bound.
- **Staying current.** The panel listens to the service's `/events` stream and re-reads `/state` on every event,
  so the header says `live`. When the stream drops it says `polling` and reconnects after 5 s, doubling to 60 s
  while the service is down; a safety refresh runs every 60 s. Both stop while the Herdr window is hidden.
- **Closing** the panel also closes its log window.

## Built from

- **One mod, `mods/mergewise/`**, no layout and no `keys.json`. `mod.json`: `"place": "none"`, title `mergewise`,
  `overlay: {kind: "window", width: 460, height: 0.7}`, and the eight palette entries above (`mod.open` with
  `{name: "mergewise"}` for Show panel; `mergewise.<action>` commands, read with `nextCommand()`, for the rest).
- **Files.** `main.js` is the view and only wires Herdr to five plain ES modules that import nothing from Herdr:
  `config.js` (config layers, loopback check, token path), `api.js` (HTTP client, action plans, link and focus
  commands), `viewmodel.js` (state to what is drawn), `sse.js` (HTTP/1.1, chunked and event-stream parsing) and
  `stream.js` (the `/events` connection). `config.json` holds the defaults; an optional, git-ignored
  `config.local.json` beside it overrides them.
- **Settings** (`config.json`, then `config.local.json`, then layout `props`): `api_base_url`
  (`http://127.0.0.1:8766/api/v1`), `token_file` (`null`: the service's rule, `$MERGEWISE_HOME/api-token`, else
  `$XDG_CONFIG_HOME/mergewise/api-token`, else `~/.config/mergewise/api-token`), `dashboard_url` (`null`: the one
  the service reports) and `poll_s` (60, kept within 15 to 600). Layout `props` may set only `poll_s` and
  `dashboard_url`; `view: "log"` and `review_id` are the log window's own props.
- **Herdr functions:** `View`, `div` (gpui-kit); `h_flex`, `v_flex` (gpui-base); `theme`, `settings`, `props`,
  `window`, `checking`, `appHome`, `home`, `readTextFile`, `exec`, `run`, `panes`, `notify`, `openOverlay` (the log:
  `kind: "window"`, `key: "mergewise-log"`, 640 x 0.6), `closeOverlay`, `nextCommand`; `cx.spawn`, `cx.timer.every`
  and `cx.timer.after`, `cx.notify`; `.loop("opacity", ...)` for the pulse; `fetch`; and the `net` module.
- **Commands it runs with `run`:** `terminal.peek` for the review's terminal, or `pane.focus` when that terminal
  has a pane.
- **Network:** only `api_base_url`, which must be plain `http://` to `127.0.0.1`, `localhost` or `[::1]`.
  `fetch` calls `GET /state`, `GET /reviews/{id}/log`, `POST /check-now`, `POST /service/pause` (body
  `{reason: "paused from Herdr"}`), `POST /service/resume` and `POST /change-requests/{ref}/review-now` (body
  `{scope: "full"}` or `{scope: "changes"}`), each with `Authorization: Bearer <token>` and a 10 s limit. `GET
  /events` goes over a raw `net` socket, because `fetch` cannot stream.
- **Programs it runs with `exec`:** `/bin/sh -c 'printf "%s\n%s" "$MERGEWISE_HOME" "$XDG_CONFIG_HOME"'` once per
  panel, since the runtime has no environment of its own; `open -- <url>` on macOS or `xdg-open <url>` on Linux
  for http(s) links only (Open, Dashboard).
- **Files it reads:** its own `config.json` and `config.local.json`, and, outside its folder, the API token file.
- **Art:** none; text, dots and borders only.

## Watch out

- **It needs the mergewise service.** Without it the panel shows `Offline` and `Can't reach mergewise at
  http://127.0.0.1:8766/api/v1` / `Is mergewise serve running?`. The token file is written by `mergewise init`
  or `mergewise serve`.
- **The folder must be named `mergewise`.** `main.js` reads its config from `appHome()/mods/mergewise/`, opens the
  log with `mod: "mergewise"`, and the palette entries call `mergewise.*` commands. Renamed, it loses its
  config and its log window.
- **Overlay props arrive through `props()`,** not `init`'s argument; read them there or the log window opens as a
  second panel.
- **Window overlays ignore Esc** and stay open, so the panel draws its own **×** and closes its log window in
  `close()`. Buttons inside a row stop the click from also toggling the row, and every clickable element stops
  mouse-down so the window does not start a drag.
- **No `process.env` and no `setTimeout`.** Read the environment once through `exec("/bin/sh", ...)`; build
  timeouts from `cx.timer.after` on an async `cx`, so they end when the copy closes.
- **`fetch` cannot stream**, so `/events` is HTTP/1.1 over `net`: chunked transfer, a 5 s limit to connect and
  receive the head, a 45 s idle limit, and caps of 64 KiB per event and 16 KiB for the head. A stream that opened
  resets the reconnect delay to 5 s.
- **Refuse what a shared layout could abuse:** a non-loopback `api_base_url`, `api_base_url` or `token_file` from
  props, a token that is not one line of printable ASCII, CR or LF in any header, and any link that is not http(s).
- **Limits:** five recent reviews; the queue shows every item; durations under a minute read `now`.
- **Assumes** macOS or Linux (`/bin/sh`, `open`/`xdg-open`); on Windows links do not open. Palette actions other
  than Show panel need the panel open. A panel edited through a symlink may not hot-reload: close and reopen it.

## Done when

- `herdr-app check` on the mod folder passes, and the palette lists the eight `mergewise:` entries.
- **mergewise: Show panel** opens a 460px window over the workspace without changing the layout; running it again
  closes it, and so does **×**.
- With the service running (or the core's `mergewise dev-stub` and a `config.local.json` pointing at it), the
  header reads `Running` with a green dot and `live` (the stub, which closes `/events` after one pass, shows
  `polling`), and the queue and recent reviews match the service's `/state`.
- Selecting a queue row shows **Open** and **Review now** (or **Full review**); a row with
  `changed_since_review: true` shows `new changes` and **Review changes**, and clicking it posts
  `{scope: "changes"}` and shows a notification.
- **Log** opens a second window with the review's log; closing the panel closes it too. **Focus** on a review that
  runs in a Herdr terminal shows that terminal in a peek.
- Opened with the service stopped, the header reads `Offline` with the `Can't reach mergewise` banner; stopped
  while the panel shows data, the banner appears and the body dims. With no token file, the banner names the path
  it looked at. An `api_base_url` of `http://example.com/api/v1` is refused with a banner
  and nothing is sent.
