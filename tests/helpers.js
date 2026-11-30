import { readFileSync } from "node:fs";

/** A fresh deep copy of the `/state` example from openapi.yaml. */
export function stateFixture() {
  return JSON.parse(readFileSync(new URL("./fixtures/state.json", import.meta.url), "utf8"));
}

/** A fake of Herdr's fetch: records calls and answers with the given {status, body} (or rejects). */
export function fakeFetch(answer) {
  const calls = [];
  const fn = async (url, options = {}) => {
    calls.push({ url, ...options });
    if (answer instanceof Error) throw answer;
    const { status, body = "" } = typeof answer === "function" ? answer(url, options) : answer;
    return { status, ok: status >= 200 && status < 300, url, text: async () => body };
  };
  fn.calls = calls;
  return fn;
}
