import { DurableObject } from "cloudflare:workers";

const STALE_MS = 90_000; // no ping for this long means the visitor is gone

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/online") return env.ASSETS.fetch(request);
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
    if (request.headers.get("Origin") !== url.origin) return new Response("Forbidden", { status: 403 });
    if (!/^[0-9a-f]{24}$/.test(url.searchParams.get("id") || "")) return new Response("Bad id", { status: 400 });
    return env.ONLINE.get(env.ONLINE.idFromName("site")).fetch(request);
  },
};

// Holds one open connection per tab and tells everyone how many people are online.
export class Online extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(request) {
    const { 0: client, 1: server } = new WebSocketPair();
    // The tag is a random id per browser, so several tabs count as one person.
    this.ctx.acceptWebSocket(server, [new URL(request.url).searchParams.get("id")]);
    server.serializeAttachment(Date.now());
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 60_000);
    this.broadcast();
    return new Response(null, { status: 101, webSocket: client });
  }

  broadcast(gone) {
    const open = this.ctx.getWebSockets().filter((ws) => ws !== gone && ws.readyState === 1);
    const people = String(new Set(open.map((ws) => this.ctx.getTags(ws)[0])).size);
    for (const ws of open) {
      try { ws.send(people); } catch {}
    }
  }

  webSocketMessage() {}

  webSocketClose(ws) {
    try { ws.close(); } catch {}
    this.broadcast(ws);
  }

  webSocketError(ws) {
    this.broadcast(ws);
  }

  async alarm() {
    let removed = false;
    for (const ws of this.ctx.getWebSockets()) {
      const last = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? ws.deserializeAttachment();
      if (Date.now() - last > STALE_MS) {
        try { ws.close(1001, "stale"); } catch {}
        removed = true;
      }
    }
    if (removed) this.broadcast();
    if (this.ctx.getWebSockets().length) await this.ctx.storage.setAlarm(Date.now() + 60_000);
  }
}
