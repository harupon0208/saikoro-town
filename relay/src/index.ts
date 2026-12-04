// 中継サーバーの入口。/room/1234 に WebSocket でつなぐと、その部屋の Room（Durable Object）につながる。
// 受け渡しの中身は ../../src/net/relayCore.ts（テストはそちら）
import { DurableObject } from 'cloudflare:workers';
import { type Att, type Peer, RelayRoom, type RoomMemo, type Sock } from '../../src/net/relayCore';

interface Env {
  ROOMS: DurableObjectNamespace<Room>;
}

/** つないでよいページ（公開先と、開発中の自分のPC） */
function allowedOrigin(origin: string): boolean {
  if (origin === 'https://harupon0208.github.io') return true;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/health') return new Response('ok');
    const m = url.pathname.match(/^\/room\/(\d{4})$/);
    if (!m) return new Response('not found', { status: 404 });
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('websocket only', { status: 426 });
    if (!allowedOrigin(req.headers.get('Origin') ?? '')) return new Response('forbidden', { status: 403 });
    return env.ROOMS.get(env.ROOMS.idFromName(m[1])).fetch(req);
  },
};

export class Room extends DurableObject<Env> {
  private relay!: RelayRoom;
  /** 同じ WebSocket にはいつも同じ Sock を使う（誰かを見分けるのに使うので） */
  private socks = new WeakMap<WebSocket, Sock>();
  private closed = new WeakSet<WebSocket>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // 「生きてる？」には、眠ったまま返事をする（起こさないので無料枠を使わない）
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"k":"ping"}', '{"k":"pong"}'));
    ctx.blockConcurrencyWhile(async () => {
      const memo: RoomMemo = (await ctx.storage.get<RoomMemo>('memo')) ?? { token: null, hostLeftAt: null };
      this.relay = new RelayRoom(
        () => this.peers(),
        memo,
        () => void ctx.storage.put('memo', memo),
        () => crypto.randomUUID(),
      );
    });
  }

  private sock(ws: WebSocket): Sock {
    let s = this.socks.get(ws);
    if (!s) {
      s = {
        send: (t) => {
          try {
            ws.send(t);
          } catch {
            // 閉じかけ
          }
        },
        close: (code, reason) => {
          this.closed.add(ws);
          try {
            ws.close(code, reason);
          } catch {
            // もう閉じている
          }
        },
      };
      this.socks.set(ws, s);
    }
    return s;
  }

  private peers(): Peer[] {
    const out: Peer[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (this.closed.has(ws)) continue;
      const att = ws.deserializeAttachment() as Att | null;
      if (att) out.push({ sock: this.sock(ws), att });
    }
    return out;
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const role = url.searchParams.get('role') === 'host' ? 'host' : 'guest';
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    // 眠っても切れない受け方（メッセージが来たら起きる）
    this.ctx.acceptWebSocket(server);
    const sock = this.sock(server);
    const att = this.relay.admit(sock, role, url.searchParams.get('token'), Date.now());
    if (att) {
      server.serializeAttachment(att);
      this.relay.welcome(sock, att);
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const att = ws.deserializeAttachment() as Att | null;
    if (!att || this.closed.has(ws)) return;
    const text = typeof message === 'string' ? message : new TextDecoder().decode(message);
    this.relay.message({ sock: this.sock(ws), att }, text);
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    this.gone(ws, code);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.gone(ws, 1011);
  }

  private gone(ws: WebSocket, code: number) {
    const att = ws.deserializeAttachment() as Att | null;
    const already = this.closed.has(ws);
    this.closed.add(ws);
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'bye');
    } catch {
      // もう閉じている
    }
    // こちらから閉じた（入れ替わり・ホストが閉じた友達など）ものも、相手には知らせる
    if (att && !(already && att.role === 'host')) this.relay.closed({ sock: this.sock(ws), att }, Date.now());
  }
}
