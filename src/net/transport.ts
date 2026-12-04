import { RELAY_URL } from './config';
import { CLOSE_NOT_FOUND, CLOSE_REPLACED, CLOSE_TAKEN, HOLD_MS } from './relayCore';
import { type LinkStats, readStats } from './stats';

// 端末どうしをつなぐ部分。本番は PeerJS（WebRTC）。開発サーバーで ?net=local を付けると、
// 同じブラウザのタブどうしを BroadcastChannel でつなぐ（自動テスト用。本番ビルドには入らない）

/** 1本のつながり。届いたメッセージは onMessage を設定するまで溜めておく */
export interface Link {
  send(msg: unknown): void;
  close(): void;
  setHandlers(onMessage: (msg: unknown) => void, onClose: () => void): void;
  /** つながり方（直接か中継か）。調べられない通信方式では無い */
  stats?: () => Promise<LinkStats | null>;
}

export interface HostEndpoint {
  /** 新しい友達がつながったとき */
  onLink: (link: Link) => void;
  close(): void;
}

export class NetError extends Error {
  constructor(
    public readonly kind: 'taken' | 'notFound' | 'network',
    message: string,
  ) {
    super(message);
  }
}

export interface Network {
  /** 部屋を開く。コードが使われていたら NetError('taken') */
  host(code: string): Promise<HostEndpoint>;
  /** 部屋に入る */
  join(code: string): Promise<Link>;
}

/** Link の実装を楽にする：受け取りを溜めておき、閉じたら一度だけ知らせる */
export function makeLink(send: (msg: unknown) => void, close: () => void) {
  let onMessage: ((m: unknown) => void) | null = null;
  let onClose: (() => void) | null = null;
  const queue: unknown[] = [];
  let closed = false;
  let closeNotified = false;
  const notifyClose = () => {
    if (closeNotified) return;
    closeNotified = true;
    onClose?.();
  };
  const link: Link = {
    send: (m) => {
      if (!closed) send(m);
    },
    close: () => {
      if (closed) return;
      closed = true;
      close();
      notifyClose();
    },
    setHandlers: (m, c) => {
      onMessage = m;
      onClose = c;
      for (const q of queue.splice(0)) m(q);
      if (closed) {
        closeNotified = false;
        notifyClose();
      }
    },
  };
  return {
    link,
    receive: (m: unknown) => {
      if (closed) return;
      if (onMessage) onMessage(m);
      else queue.push(m);
    },
    /** 相手側から閉じられた */
    remoteClosed: () => {
      if (closed) return;
      closed = true;
      if (onClose) notifyClose();
    },
  };
}

const TIMEOUT_MS = 15000;

function withTimeout<T>(p: Promise<T>, ms: number, err: () => Error): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(err()), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

// ---------------------------------------------------------------------------
// PeerJS（本番）

const PEER_PREFIX = 'saikorotown-v1-';
const NETWORK_MSG = '通信サーバーにつながりませんでした。電波のよい所でもう一度試してください';

type PeerModule = typeof import('peerjs');
type DataConnection = import('peerjs').DataConnection;

function wrapConn(conn: DataConnection, onClosed?: () => void): Link {
  const l = makeLink(
    (m) => conn.send(m),
    () => {
      conn.close();
      onClosed?.();
    },
  );
  conn.on('data', l.receive);
  conn.on('close', () => {
    l.remoteClosed();
    onClosed?.();
  });
  conn.on('error', () => l.remoteClosed());
  conn.on('iceStateChanged', (s) => {
    if (s === 'failed' || s === 'closed') l.remoteClosed();
  });
  l.link.stats = async () => {
    try {
      return readStats((await conn.peerConnection.getStats()) as unknown as Parameters<typeof readStats>[0]);
    } catch {
      return null;
    }
  };
  return l.link;
}

export const peerNetwork: Network = {
  async host(code) {
    const { Peer } = (await import('peerjs')) as PeerModule;
    const peer = new Peer(PEER_PREFIX + code, { debug: 0 });
    const ep: HostEndpoint = {
      onLink: () => {},
      close: () => peer.destroy(),
    };
    await withTimeout(
      new Promise<void>((resolve, reject) => {
        peer.on('open', () => resolve());
        peer.on('error', (e) => {
          if (e.type === 'unavailable-id') reject(new NetError('taken', 'この部屋コードは使われています'));
          else reject(new NetError('network', NETWORK_MSG));
        });
      }),
      TIMEOUT_MS,
      () => new NetError('network', NETWORK_MSG),
    ).catch((e) => {
      peer.destroy();
      throw e;
    });
    // 仲介サーバーとの接続が切れても、つながっている友達とは話せる。
    // 通信が切れた友達が入り直せるよう、つなぎ直す（失敗しても、しばらくおきに何度でも）
    const relink = () => {
      if (peer.destroyed || !peer.disconnected) return;
      try {
        peer.reconnect();
      } catch {
        // 次の確認でまた試す
      }
    };
    peer.on('disconnected', relink);
    const relinkTimer = setInterval(relink, 5000);
    ep.close = () => {
      clearInterval(relinkTimer);
      peer.destroy();
    };
    peer.on('connection', (conn) => {
      conn.on('open', () => ep.onLink(wrapConn(conn)));
    });
    return ep;
  },

  async join(code) {
    const { Peer } = (await import('peerjs')) as PeerModule;
    const peer = new Peer({ debug: 0 });
    try {
      return await withTimeout(
        new Promise<Link>((resolve, reject) => {
          peer.on('error', (e) => {
            if (e.type === 'peer-unavailable')
              reject(new NetError('notFound', `部屋 ${code} が見つかりません。番号を確かめてください`));
            else reject(new NetError('network', NETWORK_MSG));
          });
          peer.on('open', () => {
            const conn = peer.connect(PEER_PREFIX + code, { reliable: true, serialization: 'json' });
            conn.on('open', () => resolve(wrapConn(conn, () => peer.destroy())));
          });
        }),
        TIMEOUT_MS,
        () => new NetError('network', NETWORK_MSG),
      );
    } catch (e) {
      peer.destroy();
      throw e;
    }
  },
};

// ---------------------------------------------------------------------------
// BroadcastChannel（開発・自動テスト用）

type LocalMsg =
  | { kind: 'probe'; room: string; from: string }
  | { kind: 'taken'; room: string; to: string }
  | { kind: 'connect'; room: string; from: string }
  | { kind: 'accept'; room: string; to: string }
  | { kind: 'data'; room: string; from: string; to: string; data: unknown }
  | { kind: 'close'; room: string; from: string; to: string };

const CHANNEL = 'saikoro-town:net';
const HOST_END = 'host';
const rid = () => crypto.randomUUID();

export const localNetwork: Network = {
  async host(code) {
    const ch = new BroadcastChannel(CHANNEL);
    const me = rid();
    // 同じコードの部屋がないか確かめる
    const taken = await new Promise<boolean>((resolve) => {
      const t = setTimeout(() => resolve(false), 150);
      ch.onmessage = (e: MessageEvent<LocalMsg>) => {
        if (e.data.kind === 'taken' && e.data.room === code && e.data.to === me) {
          clearTimeout(t);
          resolve(true);
        }
      };
      ch.postMessage({ kind: 'probe', room: code, from: me } satisfies LocalMsg);
    });
    if (taken) {
      ch.close();
      throw new NetError('taken', 'この部屋コードは使われています');
    }
    const links = new Map<string, ReturnType<typeof makeLink>>();
    const ep: HostEndpoint = {
      onLink: () => {},
      close: () => {
        for (const l of links.values()) l.link.close();
        ch.close();
      },
    };
    const post = (m: LocalMsg) => ch.postMessage(m);
    ch.onmessage = (e: MessageEvent<LocalMsg>) => {
      const m = e.data;
      if (m.room !== code) return;
      if (m.kind === 'probe') post({ kind: 'taken', room: code, to: m.from });
      else if (m.kind === 'connect') {
        const guest = m.from;
        const l = makeLink(
          (data) => post({ kind: 'data', room: code, from: HOST_END, to: guest, data }),
          () => {
            links.delete(guest);
            post({ kind: 'close', room: code, from: HOST_END, to: guest });
          },
        );
        links.set(guest, l);
        post({ kind: 'accept', room: code, to: guest });
        ep.onLink(l.link);
      } else if (m.kind === 'data' && m.to === HOST_END) links.get(m.from)?.receive(m.data);
      else if (m.kind === 'close' && m.to === HOST_END) {
        links.get(m.from)?.remoteClosed();
        links.delete(m.from);
      }
    };
    return ep;
  },

  async join(code) {
    const ch = new BroadcastChannel(CHANNEL);
    const me = rid();
    const post = (m: LocalMsg) => ch.postMessage(m);
    const l = makeLink(
      (data) => post({ kind: 'data', room: code, from: me, to: HOST_END, data }),
      () => {
        post({ kind: 'close', room: code, from: me, to: HOST_END });
        ch.close();
      },
    );
    const ok = await new Promise<boolean>((resolve) => {
      const t = setTimeout(() => resolve(false), 1000);
      ch.onmessage = (e: MessageEvent<LocalMsg>) => {
        const m = e.data;
        if (m.room !== code) return;
        if (m.kind === 'accept' && m.to === me) {
          clearTimeout(t);
          resolve(true);
        } else if (m.kind === 'data' && m.to === me) l.receive(m.data);
        else if (m.kind === 'close' && m.to === me) {
          l.remoteClosed();
          ch.close();
        }
      };
      post({ kind: 'connect', room: code, from: me });
    });
    if (!ok) {
      ch.close();
      throw new NetError('notFound', `部屋 ${code} が見つかりません。番号を確かめてください`);
    }
    return l.link;
  },
};

// ---------------------------------------------------------------------------
// 中継サーバー（Cloudflare。relay/ フォルダ）。全員がサーバーに WebSocket でつなぎ、サーバーが受け渡す

const SERVER_MSG = 'サーバーにつながりませんでした。電波のよい所でもう一度試してください';
/** サーバーとのつながりが生きているかの確認（サーバーが眠ったまま返事をする） */
const WS_PING_MS = 25000;
const WS_DEAD_MS = 60000;

function parseEnvelope(data: unknown): { k?: unknown; id?: unknown; d?: unknown } | null {
  if (typeof data !== 'string') return null;
  try {
    const m = JSON.parse(data);
    return typeof m === 'object' && m !== null ? m : null;
  } catch {
    return null;
  }
}

/** サーバーとの1本の WebSocket に、生きているかの確認を付ける。返事が来なくなったら閉じる */
function keepAlive(ws: WebSocket): () => void {
  let last = Date.now();
  let tick = Date.now();
  ws.addEventListener('message', () => (last = Date.now()));
  const t = setInterval(() => {
    if (ws.readyState !== WebSocket.OPEN) return;
    const now = Date.now();
    // 端末が眠っていた（タイマーが遅れた）ときは数え直す
    if (now - tick > WS_PING_MS * 2) last = now;
    tick = now;
    if (now - last > WS_DEAD_MS) ws.close(4100, 'no answer');
    else ws.send(JSON.stringify({ k: 'ping' }));
  }, WS_PING_MS);
  return () => clearInterval(t);
}

const serverStats = async (): Promise<LinkStats> => ({ route: 'server', rtt: null });

export function relayNetwork(base: string): Network {
  const roomUrl = (code: string, query: string) => `${base.replace(/\/$/, '')}/room/${code}?${query}`;

  return {
    async host(code) {
      const token = crypto.randomUUID();
      const links = new Map<string, ReturnType<typeof makeLink>>();
      let ws: WebSocket | null = null;
      let ended = false;
      let stopPing = () => {};
      const send = (m: unknown) => {
        if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
      };
      const ep: HostEndpoint = {
        onLink: () => {},
        close: () => {
          ended = true;
          stopPing();
          ws?.close(1000, 'bye');
        },
      };
      const dropAll = () => {
        for (const l of links.values()) l.remoteClosed();
        links.clear();
      };

      /** サーバーにつなぐ。部屋を受け取れたら resolve */
      const connect = () =>
        new Promise<void>((resolve, reject) => {
          const s = new WebSocket(roomUrl(code, `role=host&token=${token}`));
          let ok = false;
          s.onmessage = (e) => {
            const m = parseEnvelope(e.data);
            if (!m) return;
            if (m.k === 'ok') {
              ok = true;
              ws = s;
              stopPing();
              stopPing = keepAlive(s);
              resolve();
            } else if (m.k === 'open' && typeof m.id === 'string') {
              const id = m.id;
              const l = makeLink(
                (d) => send({ k: 'msg', id, d }),
                () => {
                  links.delete(id);
                  send({ k: 'close', id });
                },
              );
              l.link.stats = serverStats;
              links.set(id, l);
              ep.onLink(l.link);
            } else if (m.k === 'msg' && typeof m.id === 'string') links.get(m.id)?.receive(m.d);
            else if (m.k === 'close' && typeof m.id === 'string') {
              const l = links.get(m.id);
              links.delete(m.id);
              l?.remoteClosed();
            }
          };
          s.onclose = (e) => {
            if (!ok) {
              reject(
                e.code === CLOSE_TAKEN
                  ? new NetError('taken', 'この部屋コードは使われています')
                  : new NetError('network', SERVER_MSG),
              );
              return;
            }
            if (ws !== s) return;
            ws = null;
            stopPing();
            // 友達はサーバーが閉じる。自分は同じ部屋につなぎ直す（友達は自動で入り直してくる）
            dropAll();
            if (!ended && e.code !== CLOSE_REPLACED) void reconnect();
          };
        });

      const reconnect = async () => {
        const until = Date.now() + HOLD_MS;
        while (!ended && Date.now() < until) {
          await new Promise((r) => setTimeout(r, 1500));
          if (ended) return;
          try {
            await withTimeout(connect(), TIMEOUT_MS, () => new NetError('network', SERVER_MSG));
            return;
          } catch (e) {
            if (e instanceof NetError && e.kind === 'taken') return;
          }
        }
      };

      await withTimeout(connect(), TIMEOUT_MS, () => new NetError('network', SERVER_MSG));
      return ep;
    },

    async join(code) {
      let s: WebSocket | null = null;
      try {
        return await withTimeout(
          new Promise<Link>((resolve, reject) => {
            const sock = new WebSocket(roomUrl(code, 'role=guest'));
            s = sock;
            let l: ReturnType<typeof makeLink> | null = null;
            let stopPing = () => {};
            sock.onmessage = (e) => {
              const m = parseEnvelope(e.data);
              if (!m) return;
              if (m.k === 'ok' && !l) {
                l = makeLink(
                  (d) => {
                    if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ k: 'msg', d }));
                  },
                  () => {
                    stopPing();
                    sock.close(1000, 'bye');
                  },
                );
                l.link.stats = serverStats;
                stopPing = keepAlive(sock);
                resolve(l.link);
              } else if (m.k === 'msg') l?.receive(m.d);
            };
            sock.onclose = (e) => {
              stopPing();
              if (l) l.remoteClosed();
              else
                reject(
                  e.code === CLOSE_NOT_FOUND
                    ? new NetError('notFound', `部屋 ${code} が見つかりません。番号を確かめてください`)
                    : new NetError('network', SERVER_MSG),
                );
            };
          }),
          TIMEOUT_MS,
          () => new NetError('network', SERVER_MSG),
        );
      } catch (e) {
        (s as WebSocket | null)?.close();
        throw e;
      }
    },
  };
}

/**
 * 使う通信方式。
 * - 開発サーバーで ?net=local：同じブラウザのタブどうし（BroadcastChannel。自動テスト用）
 * - 開発サーバーで ?relay=ws://127.0.0.1:8787：自分のPCで動かした中継サーバー
 * - ふだん：中継サーバー（RELAY_URL）。設定がなければ PeerJS
 */
export function defaultNetwork(): Network {
  const q = new URLSearchParams(location.search);
  if (import.meta.env.DEV && q.get('net') === 'local') return localNetwork;
  const devRelay = import.meta.env.DEV ? q.get('relay') : null;
  if (devRelay) return relayNetwork(devRelay);
  if (RELAY_URL) return relayNetwork(RELAY_URL);
  return peerNetwork;
}
