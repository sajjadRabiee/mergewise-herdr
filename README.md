# mergewise for Herdr

A [Herdr](https://herdr.dev) app mod for mergewise, the local service that reviews
the merge requests and pull requests you are asked to review. It shows, in a small window over your workspace:

- the service: running or paused, when it checks next, live or polling, and today's counts;
- the review running now, with **Log** and **Focus** (jump to its Herdr terminal when it runs in one);
- the queue: open MRs/PRs waiting for review, their status and settle countdown; select one to **Open** it or
  review it in full; items with new commits since their last review offer **Review changes**;
- recent reviews and their verdicts (click one for its log);
- connections whose last check failed.

The mod talks to mergewise only through its HTTP API (`/api/v1`); it never sees your code-host tokens.

![The mergewise panel in Herdr's dark theme, showing example data from the development stub](docs/screenshots/panel-dark.png)

The panel draws with Herdr's theme colors, so it follows whichever theme, light or dark, your Herdr window uses.

## Requirements

- macOS or Linux. Windows is not supported: the mod reads mergewise's environment through `/bin/sh`, opens links
  with `open` or `xdg-open`, and looks for the token where mergewise keeps it on macOS and Linux.
- The Herdr desktop app 0.1.18 or newer.
- mergewise running locally (`mergewise serve`), which writes the API token the mod reads.

## Install

```sh
git clone https://github.com/<your-github-user>/mergewise-herdr.git
HERDR_MODS="${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods"   # where Herdr looks for mods
mkdir -p "$HERDR_MODS"                                          # it does not exist before Herdr's first start
ln -sfn "$PWD/mergewise-herdr/mods/mergewise" "$HERDR_MODS/mergewise"   # -f -n: replaces an earlier link
herdr-app check "$HERDR_MODS/mergewise"
```

`ln -sfn` replaces an existing link, but not a real folder: if `$HERDR_MODS/mergewise` is a copy from an earlier
install, move it away first (`mv "$HERDR_MODS/mergewise" "$HERDR_MODS/mergewise.old"`), or `ln` puts the new link
inside it and Herdr keeps loading the old copy.

The mod declares `"place": "none"`, so installing it changes nothing in your layout. Open it from the command
palette with **mergewise: Show panel**; run the same entry again to close it.

Uninstall by removing the link: `rm "$HERDR_MODS/mergewise"`.

## Palette

| Entry | What it does |
|---|---|
| mergewise: Show panel | Opens or closes the panel window. |
| mergewise: Check now | Asks the service to check the code hosts now. |
| mergewise: Review now (selected) | Fully reviews the queue item selected in the panel at the next check, skipping the settle wait. The button reads **Full review** once the item has been reviewed before. |
| mergewise: Review changes (selected) | Reviews only what changed since the selected item's last review. Rows with new commits since their review show a **new changes** marker and a **Review changes** button. |
| mergewise: Open dashboard | Opens the mergewise dashboard in your browser. |
| mergewise: Open review log | Shows the running review's log, or the newest review's. |
| mergewise: Focus running review | Shows the Herdr terminal the running review runs in: in its pane if it has one, else in Herdr's peek. |
| mergewise: Pause / Resume | Stops or restarts new checks (a running review finishes). |

Every entry except **Show panel** is handled by the panel, so it works while the panel is open. When it is
closed, open it first.

## Review changes

When a queue item has new commits since mergewise last reviewed it, its row shows a **new changes** marker and a
**Review changes** button. That button asks for a review of only what changed since the last review; earlier
threads are context and are not repeated. Select the row for **Full review** of the whole change instead. If
nothing changed after all, mergewise says so in a notification and nothing is reviewed.

![A queue row with new commits since its last review, showing the new changes marker and the Review changes button](docs/screenshots/panel-review-changes.png)

## Keeping it in your layout (optional)

The mod ships as a window you open from the palette. To keep it on screen instead, add it to a layout of your
own. Herdr's shipped layouts are read-only, so duplicate one first:

```sh
herdr-app do layout.clone '{"name":"main","as":"my-main"}'
```

Then add a block where you want it in `~/.config/herdr-app/layouts/my-main.json`, for example as another child of
the right-hand panel stack, or as a column of its own:

```json
{ "id": "mergewise", "type": "block", "content": { "mod": "mergewise" }, "size": { "px": 360 } }
```

Or open it beside a terminal for the current tab only:

```sh
herdr-app do pane.split '{"direction":"right","mod":"mergewise"}'
```

## Configuration

`mods/mergewise/config.json` holds the defaults. Put your own values in `mods/mergewise/config.local.json` (git
ignores it); any key you leave out keeps its default.

| Key | Default | Meaning |
|---|---|---|
| `api_base_url` | `http://127.0.0.1:8766/api/v1` | Where mergewise listens. |
| `token_file` | `null` | The API token file. `null` follows mergewise's own rule: `$MERGEWISE_HOME/api-token`, else `$XDG_CONFIG_HOME/mergewise/api-token`, else `~/.config/mergewise/api-token`. |
| `dashboard_url` | `null` | Overrides the dashboard URL mergewise reports. With neither, the Dashboard button is hidden. |
| `poll_s` | `60` | Seconds between safety refreshes (15 to 600). |

Example, for the development stub on another port (see Development for the token file):

```json
{ "api_base_url": "http://127.0.0.1:8777/api/v1", "token_file": "~/tmp/dev-token" }
```

A layout block's `props` may set only `poll_s` and `dashboard_url`. The service URL and the token file come only
from `config.json` and `config.local.json`, so a layout someone shares cannot send your token elsewhere. The
service URL must be plain `http://` to `127.0.0.1`, `localhost` or `[::1]`, because mergewise listens only there;
anything else is refused with a message in the panel. The token file must hold one line without spaces or control
characters.

## How it stays up to date

The panel listens to mergewise's `/events` stream and re-reads `/state` whenever something changes. If the stream
drops, it reconnects after 5 s, backing off to 60 s while the service is down, and it refreshes every `poll_s`
seconds as a safety net. Both stop while the Herdr window is hidden and resume when it is shown again.

## Development

Tests need Node 21 or newer.

```sh
npm test                                     # node --test on the pure modules
(cd <mergewise checkout> && uv run mergewise dev-stub --port 8777)   # any bearer token works
mkdir -p ~/tmp && printf 'dev-token\n' > ~/tmp/dev-token               # the stub takes any token; the mod needs a file
```

Then point the mod at the stub with the `config.local.json` example above. The stub's `/events` sends its example
stream once and closes, so the header shows **polling** between reconnects; against a real `mergewise serve` it
shows **live**.

- `config.js`, `api.js`, `viewmodel.js`, `sse.js` and `stream.js` hold all the logic and import nothing from
  Herdr, so Node runs their tests directly. `main.js` only wires them to Herdr.
- After changing the mod, run `herdr-app check ~/.config/herdr-app/mods/mergewise`. Through the symlink, Herdr
  may not reload an open panel when you save: close it and open it again.
- Herdr writes `gpui-kit.d.ts` and `jsconfig.json` into the mod folder for editors; they are git-ignored.

## License

MIT, see [LICENSE](LICENSE).
