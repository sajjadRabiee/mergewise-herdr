// Pure: what reading `/events` over a raw socket needs. Herdr's fetch cannot stream, so the mod
// speaks HTTP/1.1 itself (stream.js). Imports nothing from Herdr, so `node --test` can load it.
//
// Socket bytes are handled as "binary strings" (one char per byte, see bytesToBinary) so chunk
// sizes count bytes; event data is decoded from UTF-8 only when an event is complete.
import { checkBaseUrl } from "./config.js";

/** Bytes → a string with one char (0..255) per byte. */
export function bytesToBinary(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return out;
}

/** Decodes a binary string holding UTF-8 bytes. Invalid or out-of-range sequences become U+FFFD; never throws. */
export function utf8FromBinary(s) {
  let out = "";
  for (let i = 0; i < s.length; ) {
    const b = s.charCodeAt(i);
    if (b < 0x80) {
      out += s[i];
      i += 1;
      continue;
    }
    // Valid lead bytes only: C2..DF (2 bytes), E0..EF (3), F0..F4 (4).
    const n = b >= 0xc2 && b <= 0xdf ? 1 : b >= 0xe0 && b <= 0xef ? 2 : b >= 0xf0 && b <= 0xf4 ? 3 : -1;
    let cp = n > 0 ? b & (0x3f >> n) : 0;
    let ok = n > 0 && i + n < s.length;
    for (let k = 1; ok && k <= n; k++) {
      const c = s.charCodeAt(i + k);
      if ((c & 0xc0) !== 0x80) ok = false;
      cp = (cp << 6) | (c & 0x3f);
    }
    const min = [0, 0x80, 0x800, 0x10000][n] ?? Infinity;
    ok = ok && cp >= min && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff);
    out += ok ? String.fromCodePoint(cp) : "\ufffd";
    i += ok ? n + 1 : 1;
  }
  return out;
}

/** A pending SSE line or event (data so far plus the unfinished line) may not exceed this. */
export const MAX_EVENT_BYTES = 64 * 1024;
/** A response head may not exceed this. */
export const MAX_HEAD_BYTES = 16 * 1024;
/** A chunk-size line ("1a2b\r\n", maybe with extensions) may not exceed this. */
const MAX_CHUNK_LINE = 16;
// Together these bound what a stream can hold (~80 KiB), far under the 1 MiB budget.

const tooBig = () => new Error("mergewise mod: an event larger than 64 KiB; dropping the stream");

/** An incremental `text/event-stream` parser. `feed` returns the events completed by this chunk.
 *  It throws when one event (or one unfinished line) grows past MAX_EVENT_BYTES. */
export function createSseParser() {
  let buffer = "";
  let event = "";
  let data = [];
  let dataBytes = 0;
  return {
    feed(text) {
      buffer += text;
      // Normalise line endings, but hold a trailing \r: its \n may come in the next chunk.
      const held = buffer.endsWith("\r") ? "\r" : "";
      const body = (held ? buffer.slice(0, -1) : buffer).replace(/\r\n?/g, "\n");
      const lines = body.split("\n");
      buffer = lines.pop() + held;
      const out = [];
      for (const line of lines) {
        if (line === "") {
          if (data.length) {
            const raw = utf8FromBinary(data.join("\n"));
            let value = raw;
            try {
              value = JSON.parse(raw);
            } catch {}
            out.push({ event: event || "message", data: value });
          }
          event = "";
          data = [];
          dataBytes = 0;
        } else if (line.startsWith(":")) {
          // comment / heartbeat
        } else {
          const colon = line.indexOf(":");
          const field = colon < 0 ? line : line.slice(0, colon);
          let value = colon < 0 ? "" : line.slice(colon + 1);
          if (value.startsWith(" ")) value = value.slice(1);
          if (field === "event") event = value;
          else if (field === "data") {
            data.push(value);
            dataBytes += value.length + 1;
            if (dataBytes > MAX_EVENT_BYTES) throw tooBig();
          }
        }
      }
      if (buffer.length + dataBytes > MAX_EVENT_BYTES) throw tooBig();
      return out;
    },
  };
}

/** Splits an HTTP response head off the buffer; null until the blank line has arrived. */
export function splitResponseHead(buffer) {
  const end = buffer.indexOf("\r\n\r\n");
  if (end < 0) return null;
  const lines = buffer.slice(0, end).split("\r\n");
  const status = Number(lines[0].split(" ")[1]);
  const chunked = lines.slice(1).some((l) => /^transfer-encoding:\s*chunked\s*$/i.test(l));
  return { status, chunked, rest: buffer.slice(end + 4) };
}

/** Decodes `Transfer-Encoding: chunked` incrementally; `feed` returns the payload so far. */
export function createChunkDecoder() {
  let buffer = "";
  let left = -1; // bytes left in the current chunk; -1 while reading a size line
  let done = false;
  return {
    feed(text) {
      buffer += text;
      let out = "";
      while (!done) {
        if (left < 0) {
          const eol = buffer.indexOf("\r\n");
          if ((eol < 0 ? buffer.length : eol) > MAX_CHUNK_LINE) throw new Error("mergewise mod: bad chunk size line");
          if (eol < 0) break;
          const size = /^([0-9a-fA-F]+)(;[^\r\n]*)?$/.exec(buffer.slice(0, eol));
          if (!size) throw new Error("mergewise mod: bad chunk size line");
          left = parseInt(size[1], 16);
          buffer = buffer.slice(eol + 2);
          if (left === 0) done = true; // the last chunk
        } else {
          if (buffer.length < left + 2) {
            const take = Math.min(left, buffer.length);
            out += buffer.slice(0, take);
            buffer = buffer.slice(take);
            left -= take;
            if (left > 0 || buffer.length < 2) break;
          } else {
            out += buffer.slice(0, left);
            buffer = buffer.slice(left);
            left = 0;
          }
          if (left === 0 && buffer.length >= 2) {
            buffer = buffer.slice(2);
            left = -1;
          } else break;
        }
      }
      return out;
    },
  };
}

const SAFE_HEADER = /^[\x20-\x7e]*$/; // printable ASCII: never CR, LF or other control characters

/** The request line and headers for `GET /events`. Throws rather than send a CR, LF or control byte. */
export function eventsRequest({ host, port, path, token }) {
  for (const value of [host, String(port), path, token]) {
    if (!SAFE_HEADER.test(value)) throw new Error("mergewise mod: refusing a header value with control characters");
  }
  const hostPart = host.includes(":") ? `[${host}]` : host;
  return [
    `GET ${path} HTTP/1.1`,
    `Host: ${hostPart}:${port}`,
    "Accept: text/event-stream",
    "Cache-Control: no-cache",
    `Authorization: Bearer ${token}`,
    "",
    "",
  ].join("\r\n");
}

/** `http://host[:port]/path` → {host, port, basePath}, for this machine only (see checkBaseUrl). */
export function parseBaseUrl(url) {
  const refused = checkBaseUrl(url);
  if (refused) throw new Error(refused);
  const m = /^http:\/\/(\[::1\]|[^/:]+)(?::(\d+))?(\/.*)?$/.exec(url);
  const host = m[1] === "[::1]" ? "::1" : m[1];
  return { host, port: m[2] ? Number(m[2]) : 80, basePath: (m[3] ?? "").replace(/\/+$/, "") };
}

/** The delay before reconnecting after a stream ended with `result` ({status, events}): a stream that opened
 *  (200 head, heartbeats count) resets to 5 s; one that never opened keeps backing off. */
export function nextReconnectDelay(prevMs, result) {
  return result?.status === 200 ? nextBackoff(null) : nextBackoff(prevMs);
}

/** Reconnect delay: 5 s, doubling, at most 60 s. */
export function nextBackoff(prevMs) {
  return prevMs == null ? 5000 : Math.min(60000, prevMs * 2);
}
