// The mergewise panel for the Herdr app. A humble object: every decision lives in the pure
// modules beside it (config.js, api.js, viewmodel.js, sse.js); this file wires Herdr to them.
import { View, div } from "gpui-kit";
import net from "net";
import { h_flex, v_flex } from "gpui-base";
import {
  appHome,
  checking,
  closeOverlay,
  exec,
  home,
  nextCommand,
  notify,
  openOverlay,
  panes,
  props,
  readTextFile,
  run,
  settings,
  theme,
  window,
} from "herdr";
import { checkBaseUrl, mergeConfig, once, parseConfigText, propsLayer, resolveTokenFile } from "./config.js";
import { ApiError, createClient, focusCommand, isUsableToken, openerCommand, planAction, readToken } from "./api.js";
import { isState, keepSelection, toViewModel } from "./viewmodel.js";
import { nextReconnectDelay } from "./sse.js";
import { openEventStream, streamEndPlan } from "./stream.js";

const MOD_DIR = () => `${appHome()}/mods/mergewise`;
const MONO = () => settings().font_family ?? "JetBrains Mono";

/** Stops a press from reaching the window overlay's drag handling. */
const noDrag = (el) => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation());

async function loadConfig(own) {
  const base = parseConfigText(await readTextFile(`${MOD_DIR()}/config.json`));
  const local = parseConfigText(await readTextFile(`${MOD_DIR()}/config.local.json`));
  // Props may tune the panel but never choose the service or the token file (see propsLayer).
  return mergeConfig(base, local, propsLayer(own));
}

async function readEnv() {
  // The runtime has no process.env; exec runs with the person's real environment.
  try {
    const r = await exec("/bin/sh", ["-c", 'printf "%s\\n%s" "$MERGEWISE_HOME" "$XDG_CONFIG_HOME"']);
    const [MERGEWISE_HOME = "", XDG_CONFIG_HOME = ""] = r.stdout.split("\n");
    return { MERGEWISE_HOME, XDG_CONFIG_HOME };
  } catch {
    return {};
  }
}

function openUrl(url) {
  const plan = openerCommand(url, window()?.platform);
  if (plan.error) return notify({ title: "mergewise", body: plan.error, level: "warning" });
  return exec(plan.command, plan.args).catch(() => notify({ title: "mergewise", body: `Could not open ${url}`, level: "error" }));
}

export default class Mergewise extends View {
  init(_props, cx) {
    // Overlay props arrive through props(), not init's argument.
    const own = props() ?? {};
    this.isLog = own.view === "log";
    this.reviewId = own.review_id ?? null;
    this.state = null;
    this.error = null;
    this.selectedRef = null;
    this.config = mergeConfig();
    this.tokenFile = null;
    this.client = null;
    this.logText = null;
    this.busy = false;
    this.again = false;
    this.sleeping = false;
    this.logOverlay = null;
    this.token = null;
    this.stream = null;
    this.live = false;
    this.backoff = null;
    this.retry = null;
    this.ended = false;
    this.env = once(readEnv); // the app's environment does not change: probe it once per copy
    this.sleep = null;
    if (checking()) return;
    cx.spawn(async (cx) => {
      // An async cx may be held across awaits; its timers belong to this copy (see AsyncContext).
      this.sleep = (ms) => new Promise((resolve) => cx.timer.after(ms, () => resolve()));
      await this.connect();
      if (this.isLog) return this.loadLog(cx);
      this.refresh(cx);
      this.startStream(cx);
      cx.timer.every(this.config.poll_s * 1000, (cx) => this.tick(cx));
      this.listen(cx);
    });
  }

  /** Loads config and token and builds the client. Never throws: failures become `this.error`. */
  async connect() {
    try {
      await this.connectOnce();
    } catch (e) {
      this.client = null;
      this.error = { code: "error", message: `mergewise mod: ${e?.message ?? e}` };
    }
  }

  async connectOnce() {
    this.config = await loadConfig(props());
    this.client = null;
    this.token = null;
    const refused = checkBaseUrl(this.config.api_base_url);
    if (refused) {
      this.error = { code: "bad-config", message: refused };
      return;
    }
    this.tokenFile = resolveTokenFile(this.config, await this.env(), home());
    const token = readToken(await readTextFile(this.tokenFile).catch(() => null));
    if (!token) {
      this.error = { code: "no-token", message: "" };
      return;
    }
    if (!isUsableToken(token)) {
      this.error = { code: "bad-token", message: "" };
      return;
    }
    this.token = token;
    // Every request is bounded (M4); the timer belongs to this copy, so it stops when the copy closes.
    this.client = createClient({ baseUrl: this.config.api_base_url, token, fetch, sleep: this.sleep });
  }

  /** Re-fetches /state; overlapping calls collapse into one follow-up. */
  refresh(cx) {
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        do {
          this.again = false;
          if (!this.client) await this.connect();
          if (this.client) {
            try {
              const state = await this.client.get("/state");
              if (!isState(state)) {
                // Keep the last good state; never render a shape toViewModel cannot read (L5).
                this.error = { code: "bad-state", message: "mergewise answered /state with an unexpected shape" };
              } else {
                this.state = state;
                this.selectedRef = keepSelection(this.selectedRef, this.state);
                this.error = null;
              }
            } catch (e) {
              this.error = e instanceof ApiError ? { code: e.code, message: e.message } : { code: "error", message: String(e) };
              if (e.code === "unauthorized") this.client = null; // re-read the token next time
            }
          }
          cx.notify();
        } while (this.again);
      } finally {
        this.busy = false;
      }
    });
  }

  /** The safety poll. Sleeps while the window is not presented; render wakes it. */
  tick(cx) {
    if (window()?.visible === false) {
      this.sleeping = true;
      this.stopStream();
      return;
    }
    this.refresh(cx);
  }

  wake(cx) {
    if (!this.sleeping || window()?.visible === false) return;
    this.sleeping = false;
    this.refresh(cx);
    this.startStream(cx);
  }

  /** Listens to /events; every event (and every end of the stream) re-fetches /state. */
  startStream(cx) {
    if (this.stream || this.retry || this.ended || this.sleeping) return;
    cx.spawn(async (cx) => {
      if (!this.client) await this.connect();
      if (!this.client || this.ended || this.sleeping) return this.scheduleStream(cx, { status: 0, events: 0 });
      const stream = openEventStream({
        net,
        baseUrl: this.config.api_base_url,
        token: this.token,
        onEvent: () => this.refresh(cx),
        onOpen: () => {
          this.live = true;
          cx.notify();
        },
        sleep: (ms) => new Promise((resolve) => cx.timer.after(ms, () => resolve())),
      });
      this.stream = stream;
      const result = await stream.done;
      const isCurrent = this.stream === stream;
      if (isCurrent) this.stream = null;
      const plan = streamEndPlan({ isCurrent, newerRunning: this.stream !== null, sleeping: this.sleeping, ended: this.ended });
      if (plan.clearLive) this.live = false;
      if (plan.refresh) {
        if (result.status === 401) this.client = null;
        this.refresh(cx); // catch anything the stream did not deliver
      }
      if (plan.reconnect) this.scheduleStream(cx, result);
      cx.notify();
    });
  }

  /** Reconnects after 5 s, doubling up to 60 s while the stream fails to open (see nextReconnectDelay). */
  scheduleStream(cx, result) {
    if (this.ended || this.sleeping) return;
    this.backoff = nextReconnectDelay(this.backoff, result);
    this.retry = cx.timer.after(this.backoff, (cx) => {
      this.retry = null;
      this.startStream(cx);
    });
  }

  stopStream() {
    this.stream?.close();
    this.stream = null;
    this.retry?.cancel?.();
    this.retry = null;
  }

  listen(cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "focus") continue;
        await this.act(command, cx);
        cx.notify();
      }
    });
  }

  async act(action, cx) {
    const plan = planAction(action, { state: this.state, selectedRef: this.selectedRef, config: this.config });
    switch (plan.kind) {
      case "error":
        return notify({ title: "mergewise", body: plan.message, level: "warning" });
      case "open":
        return openUrl(plan.url);
      case "focus":
        return this.focusTerminal(plan.terminal);
      case "log":
        return this.openLog(plan.reviewId);
      case "request":
        if (!this.client) return notify({ title: "mergewise", body: "Not connected to mergewise", level: "error" });
        try {
          await this.client.post(plan.path, plan.body);
          notify({ title: "mergewise", body: plan.done, level: "success", timeout: 3000 });
        } catch (e) {
          notify({ title: "mergewise", body: e.message ?? String(e), level: "error" });
        }
        return this.refresh(cx);
    }
  }

  focusTerminal(terminal) {
    const { name, args } = focusCommand(terminal, panes());
    run(name, args);
  }

  openLog(reviewId) {
    // Same key: a second log replaces the first in place. Kept so close() can take it along.
    this.logOverlay = openOverlay({
      mod: "mergewise",
      kind: "window",
      key: "mergewise-log",
      width: 640,
      height: 0.6,
      props: { view: "log", review_id: reviewId },
    });
  }

  /** The panel closing takes its log window with it (windows ignore Esc). */
  async close() {
    this.ended = true;
    this.stopStream();
    if (this.logOverlay) closeOverlay(this.logOverlay);
  }

  async loadLog(cx) {
    if (!this.client) return cx.notify();
    try {
      this.logText = await this.client.getText(`/reviews/${this.reviewId}/log`);
      this.error = null;
    } catch (e) {
      this.error = { code: e.code ?? "error", message: e.message ?? String(e) };
    }
    cx.notify();
  }

  // ---- drawing ----

  button(t, id, label, onClick) {
    return noDrag(
      div()
        .id(id)
        .px(8)
        .py(2)
        .rounded(5)
        .border(1)
        .border_color(t.border)
        .text_size(11.5)
        .text_color(t.foreground)
        .hover((s) => s.bg(t.hover))
        .on_click((e, cx) => {
          cx.stop_propagation(); // a button inside a row must not also toggle the row
          return onClick(e, cx);
        })
        .child(label),
    );
  }

  dot(color, pulse = false) {
    const d = div().size(7).rounded(4).bg(color).flex_none();
    return pulse ? d.loop("opacity", { from: 0.35, to: 1, period: 1200 }) : d;
  }

  section(t, title) {
    return div().pt(10).pb(4).text_size(11).font_semibold().text_color(t.dim).child(title.toUpperCase());
  }

  bannerEl(t, banner) {
    return v_flex()
      .gap(2)
      .p(8)
      .rounded(6)
      .border(1)
      .border_color(t.blocked)
      .child(div().text_color(t.blocked).text_size(12).child(banner.text))
      .when(Boolean(banner.hint), (el) => el.child(div().text_color(t.muted).text_size(11.5).child(banner.hint)));
  }

  header(t, vm, cx) {
    const overlay = props()?.overlay;
    return h_flex()
      .gap(8)
      .items_center()
      .child(this.dot(t[vm.service.tone] ?? t.unknown))
      .child(div().font_semibold().text_color(t.foreground).child("mergewise"))
      .child(div().text_color(t.muted).child(vm.service.label))
      .when(Boolean(this.state), (el) =>
        el.child(div().text_size(11).text_color(t.dim).child(this.live ? "live" : "polling")),
      )
      .child(div().flex_1())
      .when(Boolean(this.state), (el) =>
        el
          .child(this.button(t, "check", "Check now", (_e, cx) => this.act("check-now", cx)))
          .child(this.button(t, "pause", this.state.service.paused ? "Resume" : "Pause", (_e, cx) => this.act("toggle-pause", cx))),
      )
      .when(Boolean(vm.dashboardUrl), (el) => el.child(this.button(t, "dash", "Dashboard", () => openUrl(vm.dashboardUrl))))
      .when(Boolean(overlay), (el) => el.child(this.button(t, "close", "×", () => closeOverlay(overlay))));
  }

  runningEl(t, running) {
    return h_flex()
      .gap(8)
      .items_center()
      .p(8)
      .rounded(6)
      .bg(t.raised)
      .child(this.dot(t.working, true))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .child(div().text_color(t.foreground).truncate().child(running.title))
          .child(div().text_size(11.5).text_color(t.dim).child(`Review ${running.reviewId} · running ${running.since}`)),
      )
      .child(this.button(t, "run-log", "Log", () => this.openLog(running.reviewId)))
      .when(Boolean(running.terminal), (el) =>
        el.child(this.button(t, "run-focus", "Focus", () => this.focusTerminal(running.terminal))),
      );
  }

  queueRow(t, row, i) {
    const tone = t[row.tone] ?? t.unknown;
    return noDrag(
      v_flex()
        .id(`q-${i}`)
        .px(8)
        .py(5)
        .rounded(6)
        .when(row.selected, (el) => el.bg(t.selected))
        .hover((s) => s.bg(row.selected ? t.selected : t.hover))
        .on_click((_e, cx) => {
          this.selectedRef = row.selected ? null : row.ref;
          cx.notify();
        })
        .child(
          h_flex()
            .gap(8)
            .items_center()
            .child(div().text_size(11).text_color(tone).flex_none().w(64).child(row.statusLabel))
            .child(div().font_semibold().text_color(t.foreground).flex_none().child(row.displayRef))
            .child(div().text_color(t.muted).truncate().min_w(0).flex_1().child(row.draft ? `Draft: ${row.title}` : row.title))
            .when(Boolean(row.marker), (el) =>
              el.child(
                div()
                  .flex_none()
                  .px(6)
                  .rounded(4)
                  .border(1)
                  .border_color(t.accent)
                  .text_size(10.5)
                  .text_color(t.accent)
                  .child(row.marker),
              ),
            ),
        )
        .child(
          h_flex()
            .gap(8)
            .items_center()
            .pl(72)
            .text_size(11.5)
            .text_color(t.dim)
            .child(div().child(row.detail ? `${row.author} · ${row.detail}` : row.author))
            .child(div().flex_1())
            .when(row.selected, (el) => el.child(this.button(t, `q-${i}-open`, "Open", () => openUrl(row.webUrl))))
            .when(row.changed, (el) =>
              el.child(
                this.button(t, `q-${i}-changes`, "Review changes", (_e, cx) => {
                  this.selectedRef = row.ref;
                  return this.act("review-changes", cx);
                }),
              ),
            )
            .when(row.selected, (el) =>
              el.child(this.button(t, `q-${i}-review`, row.reviewNowLabel, (_e, cx) => this.act("review-now", cx))),
            ),
        ),
    );
  }

  reviewRow(t, row) {
    return noDrag(
      h_flex()
        .id(`r-${row.id}`)
        .gap(8)
        .items_center()
        .px(8)
        .py(4)
        .rounded(6)
        .hover((s) => s.bg(t.hover))
        .on_click(() => this.openLog(row.id))
        .child(div().text_size(11).text_color(t[row.tone] ?? t.unknown).flex_none().w(92).child(row.verdictLabel))
        .child(div().text_color(t.foreground).truncate().min_w(0).flex_1().child(row.title))
        .child(div().text_size(11.5).text_color(t.dim).flex_none().child(`${row.comments} ${row.comments === 1 ? "comment" : "comments"} · ${row.when}`)),
    );
  }

  render(cx) {
    const t = theme();
    if (this.isLog) return this.renderLog(t);
    this.wake(cx);
    const vm = toViewModel(this.state, {
      now: Date.now(),
      selectedRef: this.selectedRef,
      error: this.error,
      config: this.config,
      tokenFile: this.tokenFile,
    });
    const body = v_flex()
      .id("body")
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .gap(2)
      .when(vm.stale, (el) => el.opacity(0.55))
      .when(Boolean(vm.running), (el) => el.child(this.section(t, "Running")).child(this.runningEl(t, vm.running)))
      .child(this.section(t, `Queue${vm.queue.length ? ` (${vm.queue.length})` : ""}`))
      .when(vm.queue.length === 0, (el) => el.child(div().px(8).text_color(t.dim).child(vm.empty.queue)))
      .children(vm.queue.map((row, i) => this.queueRow(t, row, i)))
      .child(this.section(t, "Recent"))
      .when(vm.reviews.length === 0, (el) => el.child(div().px(8).text_color(t.dim).child(vm.empty.reviews)))
      .children(vm.reviews.map((row) => this.reviewRow(t, row)))
      .when(vm.connections.length > 0, (el) =>
        el.child(this.section(t, "Connections")).children(
          vm.connections.map((c) =>
            h_flex()
              .gap(8)
              .px(8)
              .child(this.dot(t.blocked))
              .child(div().text_color(t.foreground).child(c.label))
              .child(div().text_color(t.blocked).child(c.text)),
          ),
        ),
      );
    return v_flex()
      .id("root")
      .size_full()
      .p(12)
      .gap(6)
      .bg(t.surface)
      .text_size(12.5)
      .text_color(t.foreground)
      .child(this.header(t, vm, cx))
      .child(
        h_flex()
          .gap(6)
          .text_size(11.5)
          .text_color(t.dim)
          .child(div().flex_none().child(vm.service.detail))
          .when(Boolean(vm.service.detail && vm.today), (el) => el.child(div().child("·")))
          .when(Boolean(vm.today), (el) =>
            el.child(div().truncate().min_w(0).text_color(vm.today.failed ? t.blocked : t.dim).child(vm.today.text)),
          ),
      )
      .children(
        vm.postingPaused.map((p) => div().id(`pp-${p.id}`).text_size(11.5).text_color(t[p.tone] ?? t.muted).truncate().child(p.text)),
      )
      .when(Boolean(vm.banner), (el) => el.child(this.bannerEl(t, vm.banner)))
      .child(body);
  }

  renderLog(t) {
    const overlay = props()?.overlay;
    const text = this.logText ?? (this.error ? "" : "Loading…");
    return v_flex()
      .id("log-root")
      .size_full()
      .p(12)
      .gap(8)
      .bg(t.surface)
      .text_color(t.foreground)
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(div().font_semibold().child(`Review ${this.reviewId} log`))
          .child(div().flex_1())
          .when(Boolean(overlay), (el) => el.child(this.button(t, "log-close", "×", () => closeOverlay(overlay)))),
      )
      .when(Boolean(this.error), (el) =>
        el.child(this.bannerEl(t, { text: this.error.code === "no-token" ? `No API token at ${this.tokenFile}` : this.error.message })),
      )
      .child(
        noDrag(
          div()
            .id("log-body")
            .flex_1()
            .min_h(0)
            .overflow_y_scrollbar()
            .p(8)
            .rounded(6)
            .bg(t.background)
            .font_family(MONO())
            .text_size(12)
            .children(text.split("\n").map((line, i) => div().id(`l-${i}`).child(line || " "))),
        ),
      );
  }
}
