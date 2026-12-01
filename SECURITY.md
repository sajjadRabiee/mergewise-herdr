# Security

The mod reads the mergewise API token and sends it to the local mergewise service. It never sees your code-host
tokens: those stay in the service.

## Model

- **This machine only.** The service URL must be plain `http://` to `127.0.0.1`, `localhost` or `[::1]`; anything
  else is refused with a message in the panel, before a request is made.
- **Layouts cannot redirect the token.** A layout block's `props` may set only `poll_s` and `dashboard_url`. The
  service URL and the token file come only from `config.json` and `config.local.json`.
- **The token is checked before it is sent.** It must be one line of printable characters without spaces, and no
  header the mod writes itself may contain a CR, an LF or another control character.
- **Links.** Only `http(s)` links reach the system opener (`open --` on macOS, `xdg-open` on Linux): no `file:`,
  app paths or custom schemes.
- **Bounded input.** The `/events` stream is read with fixed limits (64 KiB per event, 16 KiB for the response
  head) and timeouts; every API request gives up after 10 s.

## Reporting a vulnerability

Please report security issues privately through the repository's private vulnerability reporting form (Security >
Report a vulnerability), not in a public issue. Include what you did, what happened, and your Herdr app version. You
will get an answer within a week.

A problem in the mergewise service itself (its API, tokens, the reviewer) belongs to the
[core repository](https://github.com/sajjadRabiee/mergewise/security); report it the same way there.
