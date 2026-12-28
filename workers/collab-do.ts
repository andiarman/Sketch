/**
 * Sketch 2026 — Cloudflare Workers + Durable Objects WebSocket Hibernation Relay
 *
 * Replaces public ntfy.sh topics for:
 * 1. Real-time room stroke/cursor/chat relay with server-side `ownerId` enforcement
 * 2. Password-locked room auth + E2EE envelope pass-through
 * 3. Low-cost WebSocket Hibernation API (zero billing when idle)
 *
 * Deploy with `wrangler deploy` after binding `COLLAB_ROOM` Durable Object in `wrangler.toml`.
 */

export interface Env {
  COLLAB_ROOM: DurableObjectNamespace;
}

interface SessionMeta {
  peerId: string;
  name: string;
  role: 'host' | 'guest';
  authenticated: boolean;
}

export class CollabRoomDO {
  private state: DurableObjectState;
  private passwordHash = '';

  constructor(state: DurableObjectState) {
    this.state = state;
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket', { status: 426 });
    }

    const url = new URL(request.url);
    const peerId = (url.searchParams.get('peerId') || crypto.randomUUID()).slice(0, 48);
    const name = (url.searchParams.get('name') || 'Collaborator').slice(0, 28);
    const role = url.searchParams.get('role') === 'host' ? 'host' : 'guest';
    const pwHash = url.searchParams.get('pwHash') || '';

    if (role === 'host' && pwHash) {
      this.passwordHash = pwHash;
      await this.state.storage.put('passwordHash', pwHash);
    } else if (!this.passwordHash) {
      this.passwordHash = (await this.state.storage.get<string>('passwordHash')) || '';
    }

    if (role === 'guest' && this.passwordHash && pwHash !== this.passwordHash) {
      return new Response('Unauthorized', { status: 401 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    const meta: SessionMeta = { peerId, name, role, authenticated: true };
    this.state.acceptWebSocket(server);
    server.serializeAttachment(meta);

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return;
    const sender = ws.deserializeAttachment() as SessionMeta | null;
    if (!sender || !sender.authenticated) return;

    let parsed: Record<string, any>;
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }

    // Server-side identity & layer-ownership enforcement (prevents client spoofing)
    parsed.fromId = sender.peerId;
    if (parsed.type === 'layer-add') {
      parsed.ownerId = sender.peerId;
      parsed.ownerName = sender.name;
    }

    const outbound = JSON.stringify(parsed);
    for (const peer of this.state.getWebSockets()) {
      if (peer === ws) continue;
      try {
        peer.send(outbound);
      } catch {
        // Ignore stale sockets; cleaned up on close/error
      }
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {}
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const match = url.pathname.match(/^\/room\/([A-Z0-9_-]{4,24})$/i);
    if (!match) {
      return new Response('Sketch Collab Worker Ready', { status: 200 });
    }
    const id = env.COLLAB_ROOM.idFromName(match[1].toUpperCase());
    return env.COLLAB_ROOM.get(id).fetch(request);
  }
};
