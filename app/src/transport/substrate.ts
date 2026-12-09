/*
 * The substrate: one MultiPath session (protocol 3) to the server, carried over every line the
 * deployment publishes, with each HTTP exchange and each WebSocket a stream of it.
 *
 * new Substrate(origin, dial) — starts the client at once when dial is true, otherwise on start()
 *   or the first request. The line list comes from the origin (/multipath/v3/lines) and replaces
 *   the one kept from last time (stored with the origin that served it), which is dialled while
 *   the fresh one is fetched, so a slow or unreachable origin delays nothing when a line works. On
 *   React Native each answer is read whole and none is compressed: the platform has neither a
 *   streaming Response nor DecompressionStream.
 *   How a line is dialled, by its url or at its address, is the platform's (platform/lineSockets).
 * substrate.start() — starts the client if it has not started; for a server somebody just chose.
 * substrate.fetch(input, init) — fetch() over the lines. It goes to the network instead, logged
 *   with the reason and counted, when no session is live after waiting for one (see below), and
 *   for a GET or HEAD also when the lines fail it or have not begun to answer within REQUEST_WAIT.
 *   Any other method is sent at most once, over the lines: once it may have reached the server, its
 *   failure is the caller's.
 * substrate.openSocket(path) → Wire — a WebSocket to the origin over a fresh stream, the updates
 *   socket's and the live screen's open(); directly, logged and counted, when no session is live
 *   after waiting for one as fetch does, or the stream has not opened within REQUEST_WAIT.
 * The wait for a session, at most FALLBACK_AFTER: in the start's first FALLBACK_AFTER; whenever a
 *   session ended less than REPLACING ago, since its successor is then usually seconds away (a
 *   server restart); and whenever the lines have worked here and no wait has run out since — a
 *   session redialling its lines, as on the app's return from the background, is back within a
 *   second or two, and the network is the fallback, not the first try. A wait that runs out stops
 *   the waiting until a line is up again, so a network the lines do not work from costs one wait,
 *   not one per request.
 * substrate.quickestLine() → { origin, id } — where to fetch one large file from: of the lines that
 *   are up and answer (not soft down), the one with the smallest round trip the session measures.
 *   A large file goes to the system's own downloader over that one line rather than over every
 *   line at once, which would cost each line the whole file. Before any line is measured (or before
 *   the client starts) it is this server's origin with id null, which the caller shows.
 * substrate.diagnostics() → Diagnostics — everything the lines panel shows and copies: the client's
 *   stats (session, every line, every stream), the fallbacks with their reasons, and the latest
 *   events (lines up and down, sessions started and ended).
 * Every fetch and openSocket first lets the client look for a suspension (client.resumed()): the
 *   OS suspends an app in the background, and the first thing the app does on its return is often
 *   to open a socket. A session the server has ended meanwhile is then replaced before the socket
 *   waits for it, and one the server still holds is redialled; see PROTOCOL.md section 5.6 of
 *   multipath.
 * substrate.close() — says goodbye to the server, if the client started; for a Connection being
 *   replaced.
 *
 * Example: const s = new Substrate(origin, true); const res = await s.fetch(`${origin}/mt/chat`);
 *
 * Everything the app fetches goes through here except two kinds, each for a reason: the calls to
 * cheese-auth (api/auth.ts) — signing in rides the httpOnly refresh cookie, which a browser attaches
 * only to its own requests, never to bytes a script sends over another transport, and a picture is
 * posted as the platform's own file upload — and an installer download (one large file for the
 * system to fetch, from quickestLine()). The page's own files ride the lines through the service
 * worker (worker/sw.ts).
 */
import { Client, createLineRouter, type ClientEvent, type ClientStats, type LineRouter, type StoredLines } from "@micro-teams/multipath";
import { lineSockets } from "../platform/lineSockets";
import { isWeb } from "../platform/platform";
import { storage } from "../platform/storage";
import type { Wire } from "./updates/socket";

/** How long after the start requests wait for the first live session before going to the network. */
const FALLBACK_AFTER = 3000;
/** How long a GET waits for the head of its answer, or a socket for its stream to open, before
 * going to the network: a line that died silently is noticed within a second, and every live line
 * answers well within this. */
const REQUEST_WAIT = 10_000;
/** How long after a session ended a request still waits for the next one. */
const REPLACING = 5000;
/** How many fallbacks and events the diagnostics keep. */
const KEPT = 50;

export type Diagnostics = {
  origin: string;
  at: string;
  client: ClientStats;
  fallbacks: { count: number; recent: { at: string; url: string; reason: string }[] };
  events: { at: string; event: ClientEvent }[];
};

type Inner = { send(d: string | Uint8Array): void; close(): void } & Omit<Wire, "send" | "close">;

const native = !isWeb;
const asWebSocket = (url: string) => url.replace(/^http/, "ws");

function within<T>(p: Promise<T>, ms: number): Promise<T | "late"> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve("late"), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e: unknown) => (clearTimeout(t), reject(e)),
    );
  });
}

type Started = { client: Client; router: LineRouter };

export class Substrate {
  private started: Started | null = null;
  private readonly fallbacks: Diagnostics["fallbacks"] = { count: 0, recent: [] };
  private readonly events: Diagnostics["events"] = [];
  private endedAt = 0;
  private startedAt = 0;
  /** A line has come up since the last wait for a session ran out. */
  private linesWork = false;

  constructor(
    private readonly origin: string,
    dial: boolean,
  ) {
    if (dial) this.start();
  }

  start(): Started {
    if (this.started) return this.started;
    this.startedAt = Date.now();
    const key = `multipath-lines:${this.origin}`;
    const onEvent = (event: ClientEvent) => {
      if (event.type === "fallback") return this.fellBack(event.url, event.reason);
      if (event.type === "session-end") this.endedAt = Date.now();
      if (event.type === "line" && event.up) this.linesWork = true;
      this.events.push({ at: new Date().toISOString(), event });
      this.events.splice(0, this.events.length - KEPT);
    };
    const client = new Client({
      entry: this.origin,
      store: {
        load: async () => storage.getJson<StoredLines>(key),
        save: async (stored) => storage.setJson(key, stored),
      },
      compression: !native,
      buffered: native,
      onEvent,
      ...lineSockets,
    });
    const router = createLineRouter({
      entry: this.origin,
      client,
      fallbackAfterMs: FALLBACK_AFTER,
      requestTimeoutMs: REQUEST_WAIT,
      onEvent,
      log: (m) => console.warn(`multipath: ${m}`),
    });
    this.started = { client, router };
    return this.started;
  }

  private fellBack(url: string, reason: string) {
    this.fallbacks.count += 1;
    this.fallbacks.recent.push({ at: new Date().toISOString(), url: url.split("?")[0], reason });
    this.fallbacks.recent.splice(0, this.fallbacks.recent.length - KEPT);
  }

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request && !init ? input : new Request(input, init);
    const { client, router } = this.start();
    client.resumed();
    // The router waits only in its own start window; a session being replaced or redialled is
    // waited for here.
    if (this.waitsAgain()) await this.live(client, FALLBACK_AFTER);
    return router.fetch(request);
  };

  /** Whether a request waits for a session now beyond the start's window (see the header). */
  private waitsAgain(): boolean {
    return Date.now() - this.endedAt < REPLACING || this.linesWork;
  }

  /** How long a request waits for a session now: the rest of the start's window, or FALLBACK_AFTER. */
  private waitMs(): number {
    return this.waitsAgain() ? FALLBACK_AFTER : Math.max(0, FALLBACK_AFTER - (Date.now() - this.startedAt));
  }

  private async live(client: Client, ms: number): Promise<boolean> {
    if (await client.live(ms)) return true;
    if (ms > 0) this.linesWork = false;
    return false;
  }

  openSocket = (path: string): Wire => {
    const { client } = this.start();
    client.resumed();
    let inner: Inner | null = null;
    let dropped = false;
    const wire: Wire = {
      send: (data) => {
        if (!inner) throw new Error("socket not open yet");
        inner.send(data);
      },
      close: () => {
        dropped = true;
        inner?.close();
      },
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
    };
    const attach = (ws: Inner, opened: boolean) => {
      if (dropped) return ws.close();
      inner = ws;
      ws.onmessage = (ev) => wire.onmessage?.(ev);
      ws.onclose = () => wire.onclose?.();
      ws.onerror = (e) => wire.onerror?.(e);
      if (opened) wire.onopen?.();
      else ws.onopen = () => wire.onopen?.();
    };
    const name = path.split("?")[0];
    const direct = (reason: string) => {
      console.warn(`multipath: socket ${name} goes to the network: ${reason}`);
      this.fellBack(`${this.origin}${name}`, reason);
      const ws = new WebSocket(asWebSocket(this.origin) + path);
      ws.binaryType = "arraybuffer"; // binary frames as bytes, as they arrive over the lines
      attach(ws as unknown as Inner, false);
    };
    void (async () => {
      // Waiting is worth it only while a session may still come (see the header). With none
      // otherwise (a line list this page cannot use, say), every open would wait for nothing.
      const wait = this.waitMs();
      if (!(await this.live(client, wait))) return direct(wait > 0 ? `no live session within ${wait} ms` : "no live session");
      const opening = client.openWebSocket(path);
      try {
        const ws = await within(opening, REQUEST_WAIT);
        if (ws === "late") {
          void opening.then((late) => late.close(), () => {});
          return direct(`not open over the lines within ${REQUEST_WAIT} ms`);
        }
        attach(ws as unknown as Inner, true);
      } catch (e) {
        console.warn(`multipath: socket ${name} failed over the lines: ${String(e)}`);
        wire.onerror?.(e);
      }
    })();
    return wire;
  };

  quickestLine(): { origin: string; id: string | null } {
    const lines = this.started?.client.stats().lines ?? [];
    const best = lines.filter((l) => l.state === "up" && !l.soft && l.rttMs > 0).sort((a, b) => a.rttMs - b.rttMs)[0];
    return best ? { origin: best.url, id: best.id } : { origin: this.origin, id: null };
  }

  diagnostics(): Diagnostics {
    return {
      origin: this.origin,
      at: new Date().toISOString(),
      client: this.start().client.stats(),
      fallbacks: { count: this.fallbacks.count, recent: [...this.fallbacks.recent] },
      events: [...this.events],
    };
  }

  close() {
    if (this.started) void this.started.client.close();
  }
}
