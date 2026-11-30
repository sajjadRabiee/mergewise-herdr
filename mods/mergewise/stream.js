// `/events` over a raw socket: Herdr's fetch cannot stream. `net` is passed in (gpui-shell's
// `net` module in the app, a fake in tests), so this file imports nothing from the runtime.
import {
  bytesToBinary,
  createChunkDecoder,
  createSseParser,
  eventsRequest,
  parseBaseUrl,
  splitResponseHead,
  MAX_HEAD_BYTES,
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
export function openEventStream({ net, baseUrl, token, onEvent, onOpen = () => {}, sleep = null, now = Date.now }) {
  let socket = null;
  let closed = false;
  const shut = () => {
    try {
      socket?.close();
    } catch {}
  };

  const timedOut = (ms) => new Error(`timed out after ${ms} ms`);
  const within = (promise, ms) => {
    if (!sleep) return promise;
    if (ms <= 0) {
      promise.catch?.(() => {});
      return Promise.reject(timedOut(0));
    }
    return Promise.race([
      promise,
      sleep(ms).then(() => {
        throw timedOut(ms);
      }),
    ]);
  };

  const done = (async () => {
    let head = null;
    let events = 0;
    try {
      const { host, port, basePath } = parseBaseUrl(baseUrl);
      // One deadline for connecting and the whole response head, not one per read.
      const headDeadline = now() + CONNECT_TIMEOUT_MS;
      const connecting = net.connect(host, port);
      // A connect that answers after its timeout still gets closed.
      connecting.then((late) => (socket ? null : closed && late?.close?.()), () => {});
      socket = await within(connecting, headDeadline - now());
      if (closed) return { status: 0, events };
      await socket.write(eventsRequest({ host, port, path: `${basePath}/events`, token }));
      let buffer = "";
      let chunks = null;
      const parser = createSseParser();
      while (!closed) {
        const bytes = await within(socket.read(), head ? IDLE_TIMEOUT_MS : headDeadline - now());
        if (bytes == null) break;
        let text = typeof bytes === "string" ? bytes : bytesToBinary(bytes);
        if (!head) {
          buffer += text;
          head = splitResponseHead(buffer);
          const headBytes = head ? buffer.length - head.rest.length : buffer.length;
          if (headBytes > MAX_HEAD_BYTES) {
            head = null; // not an answer we accept
            throw new Error("mergewise mod: response head larger than 16 KiB");
          }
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

/**
 * What the panel does when a stream ends. A stream that is no longer the current one while a newer one runs
 * (the window was hidden and shown again before the old read gave up) must not touch `live` or start work.
 * While hidden or after close, clear `live` but fetch nothing.
 */
export function streamEndPlan({ isCurrent, newerRunning, sleeping, ended }) {
  if (!isCurrent && newerRunning) return { clearLive: false, refresh: false, reconnect: false };
  const active = !sleeping && !ended;
  return { clearLive: true, refresh: active, reconnect: active };
}
