// Pure: the mod's configuration. Imports nothing from Herdr, so `node --test` can load it.

/** Defaults for the real service. `token_file: null` means "use core's rule" (resolveTokenFile). */
export const DEFAULTS = Object.freeze({
  api_base_url: "http://127.0.0.1:8766/api/v1",
  token_file: null,
  dashboard_url: null,
  poll_s: 60,
});

const KEYS = Object.keys(DEFAULTS);

/** What each key accepts; anything else keeps the earlier value. */
const VALID = {
  api_base_url: (v) => typeof v === "string" && v.length > 0,
  token_file: (v) => v === null || (typeof v === "string" && v.length > 0),
  dashboard_url: (v) => v === null || (typeof v === "string" && v.length > 0),
  poll_s: (v) => typeof v === "number" && Number.isFinite(v),
};

/** Keys a layout block's props may set. The service URL and token file come only from the config files:
 *  a shared layout must not be able to send the token (or any file) elsewhere. */
const PROPS_KEYS = ["poll_s", "dashboard_url"];

/** The part of a layout block's props the config takes. */
export function propsLayer(props) {
  const out = {};
  for (const key of PROPS_KEYS) if (props && props[key] !== undefined) out[key] = props[key];
  return out;
}

const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?(\/[^\s]*)?$/;

/** null when `url` is plain http to this machine (the service binds 127.0.0.1 only), else why not. */
export function checkBaseUrl(url) {
  if (typeof url === "string" && LOOPBACK.test(url)) return null;
  return `api_base_url must be http://127.0.0.1, localhost or [::1] (got ${String(url).slice(0, 80) || "nothing"})`;
}

/** Merges config layers left to right; later layers win. Unknown keys and undefined values are ignored. */
export function mergeConfig(...layers) {
  const out = { ...DEFAULTS };
  for (const layer of layers) {
    if (!layer || typeof layer !== "object") continue;
    for (const key of KEYS) {
      if (layer[key] !== undefined && VALID[key](layer[key])) out[key] = layer[key];
    }
  }
  out.api_base_url = out.api_base_url.replace(/\/+$/, "");
  out.poll_s = Math.min(600, Math.max(15, out.poll_s));
  return out;
}

/** Expands a leading `~` or `~/`; other paths (including `~user`) are returned as they are. */
export function expandHome(path, home) {
  if (path === "~") return home;
  if (path.startsWith("~/")) return home.replace(/\/+$/, "") + path.slice(1);
  return path;
}

/** Parses a config file's text: an object, or null when absent or invalid. Never throws. */
export function parseConfigText(text) {
  if (text == null) return null;
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

const trimSlash = (dir) => dir.replace(/\/+$/, "");

/**
 * Where the API token lives: the config's `token_file`, else `$MERGEWISE_HOME/api-token`, else
 * `$XDG_CONFIG_HOME/mergewise/api-token`, else `~/.config/mergewise/api-token` (core's rule).
 */
export function resolveTokenFile(config, env, home) {
  if (config.token_file) return expandHome(config.token_file, home);
  if (env.MERGEWISE_HOME) return `${trimSlash(env.MERGEWISE_HOME)}/api-token`;
  if (env.XDG_CONFIG_HOME) return `${trimSlash(env.XDG_CONFIG_HOME)}/mergewise/api-token`;
  return `${trimSlash(home)}/.config/mergewise/api-token`;
}

/** Wraps an async function so it runs once; every later call gets the first call's promise. */
export function once(fn) {
  let promise = null;
  return () => (promise ??= fn());
}
