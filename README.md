<p align="center"><img src="docs/icon.png" width="112" alt="mergewise icon: a merge graph whose branch ends in a yellow check mark"></p>

<h1 align="center">mergewise for Herdr</h1>

<p align="center"><b>Watch your mergewise code reviews, and start new ones, without leaving Herdr.</b></p>

<p align="center">
  <a href="LICENSE"><img src="docs/badges/license.svg" alt="license: MIT"></a>
  <a href="https://herdr.dev"><img src="docs/badges/herdr.svg" alt="Herdr app 0.1.18 or newer"></a>
  <a href="#requirements"><img src="docs/badges/platform.svg" alt="platform: macOS and Linux"></a>
  <a href="CONTRIBUTING.md#checks"><img src="docs/badges/node.svg" alt="tests: Node 21 or newer"></a>
</p>

<table align="center">
  <tr>
    <td><img src="docs/screenshots/panel-dark.png" width="400" alt="The mergewise panel in Herdr's dark theme: the running review, the queue and recent reviews, with example data"></td>
    <td><img src="docs/screenshots/panel-review-changes.png" width="400" alt="A queue row with new commits since its last review, showing the new changes marker and the Review changes button"></td>
  </tr>
  <tr>
    <td align="center">The panel, over your workspace</td>
    <td align="center"><b>Review changes</b> on a row with new commits</td>
  </tr>
</table>

[mergewise](https://github.com/sajjadRabiee/mergewise) is a local service that reviews the GitLab merge requests and
GitHub pull requests you are asked to review. This [Herdr](https://herdr.dev) mod puts it in a small window over
your workspace:

- **The service**: running or paused, when it checks next, live or polling, and today's counts.
- **The review running now**, with **Log** and **Focus** (jump to its Herdr terminal).
- **The queue**: open MRs/PRs waiting for review, their status and settle countdown. Select one to **Open** it or
  review it in full; items with new commits since their last review offer **Review changes**.
- **Recent reviews** and their verdicts (click one for its log), and connections whose last check failed.

The mod talks to mergewise only through its local HTTP API (`/api/v1`); it never sees your code-host tokens. It
draws with Herdr's theme colors, so it follows whichever theme, light or dark, your Herdr window uses.

## Part of mergewise

| Repository | What it is |
|---|---|
| [mergewise](https://github.com/sajjadRabiee/mergewise) | The service: polls your code hosts, runs the reviews, posts the results. Its HTTP API is what this mod uses. |
| [mergewise-dashboard](https://github.com/sajjadRabiee/mergewise-dashboard) | The web dashboard: connections, repos, lessons and settings, over the same API. |
| **mergewise-herdr** (this one) | Status, queue and actions inside the Herdr desktop app. |

## Requirements

- **macOS or Linux.** Windows is not supported: the mod reads mergewise's environment through `/bin/sh`, opens
  links with `open` or `xdg-open`, and looks for the token where mergewise keeps it on macOS and Linux.
- **The Herdr desktop app**, 0.1.18 or newer.
- **mergewise** running locally (`mergewise serve`), which writes the API token the mod reads. See the
  [core repository](https://github.com/sajjadRabiee/mergewise#install) to install it.

## Install

```sh
git clone https://github.com/sajjadRabiee/mergewise-herdr.git
HERDR_MODS="${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods"   # where Herdr looks for mods
mkdir -p "$HERDR_MODS"                                          # it does not exist before Herdr's first start
ln -sfn "$PWD/mergewise-herdr/mods/mergewise" "$HERDR_MODS/mergewise"   # -f -n: replaces an earlier link
herdr-app check "$HERDR_MODS/mergewise"
```

Then open Herdr's command palette and run **mergewise: Show panel**; run it again to close the panel. With
mergewise on its default port and token file there is nothing to configure.

The mod declares `"place": "none"`, so installing it changes nothing in your layout.

- **Updating:** `git pull` in the clone. Close and reopen the panel to load the new version.
- **An earlier copy in the way:** `ln -sfn` replaces an existing link, but not a real folder. If
  `$HERDR_MODS/mergewise` is a copy from an earlier install, move it away first
  (`mv "$HERDR_MODS/mergewise" "$HERDR_MODS/mergewise.old"`), or `ln` puts the new link inside it and Herdr keeps
  loading the old copy.
- **Uninstall:** remove the link, `rm "$HERDR_MODS/mergewise"`.

## Palette actions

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
**Review changes** button (second screenshot above). That button asks for a review of only what changed since the
last review; earlier threads are context and are not repeated. Select the row for **Full review** of the whole
change instead. If nothing changed after all, mergewise says so in a notification and nothing is reviewed.

## Configuration

`mods/mergewise/config.json` holds the defaults. Put your own values in `mods/mergewise/config.local.json` (git
ignores it); any key you leave out keeps its default.

| Key | Default | Meaning |
|---|---|---|
| `api_base_url` | `http://127.0.0.1:8766/api/v1` | Where mergewise listens. |
| `token_file` | `null` | The API token file. `null` follows mergewise's own rule: `$MERGEWISE_HOME/api-token`, else `$XDG_CONFIG_HOME/mergewise/api-token`, else `~/.config/mergewise/api-token`. |
| `dashboard_url` | `null` | Overrides the dashboard URL mergewise reports. With neither, the Dashboard button is hidden. |
| `poll_s` | `60` | Seconds between safety refreshes (15 to 600). |

For example, for mergewise on another port:

```json
{ "api_base_url": "http://127.0.0.1:8780/api/v1" }
```

The service URL must be plain `http://` to `127.0.0.1`, `localhost` or `[::1]`, because mergewise listens only
there; anything else is refused with a message in the panel. The token file must hold one line without spaces or
control characters. See [SECURITY.md](SECURITY.md) for why.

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

A layout block's `props` may set only `poll_s` and `dashboard_url`. The service URL and the token file come only
from `config.json` and `config.local.json`, so a layout someone shares cannot send your token elsewhere.

## How it stays up to date

The panel listens to mergewise's `/events` stream and re-reads `/state` whenever something changes. If the stream
drops, it reconnects after 5 s, backing off to 60 s while the service is down, and it refreshes every `poll_s`
seconds as a safety net. Both stop while the Herdr window is hidden and resume when it is shown again.

## Contributing

Bug reports and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers the development setup
(against the core's development stub, with example data), the checks (`npm test`, `herdr-app check`) and the
rules. Please follow the [Code of Conduct](CODE_OF_CONDUCT.md), and report security issues privately as described
in [SECURITY.md](SECURITY.md).

## License

MIT, see [LICENSE](LICENSE).
