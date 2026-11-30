// `/events` over a raw socket: Herdr's fetch cannot stream. `net` is passed in (gpui-shell's
// `net` module in the app, a fake in tests), so this file imports nothing from the runtime.
import {
  bytesToBinary,
  createChunkDecoder,
  createSseParser,
  eventsRequest,
  parseBaseUrl,
  splitResponseHead,
} from "./sse.js";

/** Connecting and the response head must arrive within this. */
export const CONNECT_TIMEOUT_MS = 5000;
/** An open stream silent for this long is dead (the service pings every 15 s). */
export const IDLE_TIMEOUT_MS = 45000;

/**
 * Opens the event stream. `onOpen()` runs once a 200 head has arrived; `onEvent({event, data})`
 * runs for each complete event. `sleep(ms) -> Promise` bounds connect, head and idle waits (the
 * runtime has no setTimeout; without it nothing times out).
 * Returns {done, close}: `done` resolves with {status, events, error?} once the stream ends
 * (status 0 when it never got an answer); `close()` stops it.
 */
export function openEventStream({ net, baseUrl, token, onEvent, onOpen = () => {}, sleep = null }) {
  let socket = null;
  let closed = false;
  const shut = () => {
    try {
      socket?.close();
    } catch {}
  };

  const within = (promise, ms) =>
    sleep
      ? Promise.race([
          promise,
          sleep(ms).then(() => {
            throw new Error(`timed out after ${ms} ms`);
          }),
        ])
      : promise;

  const done = (async () => {
    let head = null;
    let events = 0;
    try {
      const { host, port, basePath } = parseBaseUrl(baseUrl);
      const connecting = net.connect(host, port);
      // A connect that answers after its timeout still gets closed.
      connecting.then((late) => (socket ? null : closed && late?.close?.()), () => {});
      socket = await within(connecting, CONNECT_TIMEOUT_MS);
      if (closed) return { status: 0, events };
      await socket.write(eventsRequest({ host, port, path: `${basePath}/events`, token }));
      let buffer = "";
      let chunks = null;
      const parser = createSseParser();
      while (!closed) {
        const bytes = await within(socket.read(), head ? IDLE_TIMEOUT_MS : CONNECT_TIMEOUT_MS);
        if (bytes == null) break;
        let text = typeof bytes === "string" ? bytes : bytesToBinary(bytes);
        if (!head) {
          buffer += text;
          head = splitResponseHead(buffer);
          if (!head) continue;
          if (head.status !== 200) break;
          onOpen();
          text = head.rest;
          buffer = "";
          if (head.chunked) chunks = createChunkDecoder();
        }
        if (chunks) text = chunks.feed(text);
        for (const event of parser.feed(text)) {
          events += 1;
          onEvent(event);
          if (closed) break;
        }
      }
      return { status: head?.status ?? 0, events };
    } catch (error) {
      return { status: head?.status ?? 0, events, error };
    } finally {
      closed = true;
      shut();
    }
  })();

  return {
    done,
    close() {
      closed = true;
      shut();
    },
  };
}
