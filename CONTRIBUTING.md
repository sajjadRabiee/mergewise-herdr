# Contributing

Thanks for helping. The mod is small on purpose: it shows what the mergewise service reports and sends the
requests you click. These notes keep it that way, and keep it safe to run next to real tokens.

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Setup

You need Node 21 or newer (for the tests), the Herdr desktop app, and a checkout of the
[core repository](https://github.com/sajjadRabiee/mergewise) next to this one for its development stub.

```sh
git clone https://github.com/sajjadRabiee/mergewise-herdr.git
cd mergewise-herdr
npm test                                     # no dependencies to install

# Load your working copy in Herdr (see the README for what each line does):
HERDR_MODS="${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods"
mkdir -p "$HERDR_MODS" && ln -sfn "$PWD/mods/mergewise" "$HERDR_MODS/mergewise"

mkdir -p ~/tmp && printf 'dev-token\n' > ~/tmp/dev-token      # the stub takes any token; the mod needs a file

# Run the core's development stub on a port of its own, with example data (acme, alice, bob).
# It stays in the foreground, so give it a terminal of its own:
(cd ../mergewise && uv run mergewise dev-stub --port 8777)
```

Point the mod at the stub in `mods/mergewise/config.local.json` (git ignores it):

```json
{ "api_base_url": "http://127.0.0.1:8777/api/v1", "token_file": "~/tmp/dev-token" }
```

Then open the panel from Herdr's command palette (**mergewise: Show panel**). Herdr may not reload an open panel
when you save through the symlink: close it and open it again.

## Checks

Run both before every commit:

```sh
npm test                                              # node --test on the pure modules
herdr-app check "$HERDR_MODS/mergewise"               # Herdr's own check of the mod
```

## How the code is laid out

- `config.js`, `api.js`, `viewmodel.js`, `sse.js` and `stream.js` hold all the logic. They import nothing from
  Herdr, so Node runs their tests directly.
- `main.js` only wires them to Herdr: it reads files, calls the network and draws. Keep decisions out of it; if a
  change needs a test, the logic belongs in one of the pure modules.
- Herdr writes `gpui-kit.d.ts` and `jsconfig.json` into the mod folder for editors. Read them for the runtime's
  API; never edit or commit them.

## Rules

- **TDD.** Write the failing test first, watch it fail, then make it pass. A bug fix starts with a test that
  reproduces it.
- **The API contract comes first.** The mod codes against the core repository's `api/openapi.yaml`. If you need
  something the contract does not have, open an issue there instead of working around it. `tests/fixtures/state.json`
  is the contract's `/state` example; after a contract change, regenerate it from your core checkout:

  ```sh
  uv run -q --with pyyaml python -c "
  import yaml, json
  d = yaml.safe_load(open('../mergewise/api/openapi.yaml'))
  ex = d['paths']['/state']['get']['responses']['200']['content']['application/json']['example']
  json.dump(ex, open('tests/fixtures/state.json', 'w'), indent=2)"
  ```

  Tests that depend on a detail of the fixture set that detail themselves, so a new example does not break them.
- **The mod changes nothing outside its window.** No layout, key or settings changes: users add it to a layout
  themselves (see the README).
- **Security.** Read [SECURITY.md](SECURITY.md) before touching the token, the service URL, the event stream or
  link opening. Report security issues privately through the repository's private vulnerability reporting form
  (Security > Report a vulnerability), not in a public issue.
- **Scrub gate.** `tests/scrub.test.js` fails on private names, home-directory paths, private ticket keys and
  real-looking tokens in any file in the repo. It uses the same method and digest list as the core repository.
  Examples use `acme`, `alice` and `bob`, and paths like `/home/alice`.
- **Images.** Screenshots come from the development stub only, never from a service with real data. Look at every
  image before you commit it, and check it carries no metadata: `strings -n 6 image.png | grep -i -E "users|home"`
  should print nothing. README images are files in this repo, referenced by relative path.

## Commits

- [Conventional Commits](https://www.conventionalcommits.org): `feat:`, `fix:`, `docs:`, `test:`, `chore:`, with
  an optional scope (`fix(stream): ...`).
- Small commits, one change each, with the tests for that change in the same commit. Every commit passes both
  checks above.
- Say why in the body when the subject cannot.
