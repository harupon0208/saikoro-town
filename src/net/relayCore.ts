// 中継サーバー（Cloudflare の Durable Object）の中身。部屋ごとに1つ動き、ホストと友達のメッセージを受け渡すだけ。
// ゲームのルールは知らない（判定は今までどおりホストの端末）。Cloudflare に依存しない形にして、テストできるようにしている。
//
// つながり方（すべて JSON の文字列）
//   ホスト ⇄ サーバー：  サーバー→ホスト {k:'ok'} {k:'open',id} {k:'msg',id,d} {k:'close',id}
//                        ホスト→サーバー {k:'msg',id,d} {k:'close',id}
//   友達 ⇄ サーバー：    サーバー→友達 {k:'ok'} {k:'msg',d}    友達→サーバー {k:'msg',d}
// 閉じるときの番号：4001 = 部屋コードが使われている、4002 = ホストがいなくなった、4004 = 部屋がない、4000 = 入れ替わり

export const CLOSE_TAKEN = 4001;
export const CLOSE_HOST_GONE = 4002;
export const CLOSE_NOT_FOUND = 4004;
export const CLOSE_REPLACED = 4000;

/** ホストが切れてから、同じホスト（合言葉が同じ）だけが部屋に戻れる時間 */
export const HOLD_MS = 10 * 60 * 1000;
/** 1通の大きさの上限（ゲームの状態でも十分おさまる） */
export const MAX_MESSAGE = 512 * 1024;

export interface Sock {
  send(text: string): void;
  close(code: number, reason: string): void;
}

/** つながりごとに覚えておくこと（Cloudflare では WebSocket に付けて保存し、眠っても残る） */
export type Att = { role: 'host' } | { role: 'guest'; id: string };

export interface Peer {
  sock: Sock;
  att: Att;
}

/** 部屋の記録（Cloudflare では保存領域に置く） */
export interface RoomMemo {
  /** ホストの合言葉（ホストが入り直すときの本人確認） */
  token: string | null;
  /** ホストが切れた時刻（いるあいだは null） */
  hostLeftAt: number | null;
}

export class RelayRoom {
  constructor(
    /** いまつながっている全員（閉じかけのものも含みうる） */
    private readonly peers: () => Peer[],
    readonly memo: RoomMemo,
    private readonly saveMemo: () => void,
    private readonly newId: () => string,
  ) {}

  private host(except?: Sock): Peer | undefined {
    return this.peers().find((p) => p.att.role === 'host' && p.sock !== except);
  }

  private guest(id: string): Peer | undefined {
    return this.peers().find((p) => p.att.role === 'guest' && p.att.id === id);
  }

  /**
   * つながってきた。受け入れるならそのつながりに付ける Att を返す（受け入れないときは閉じて null）。
   * 受け入れたあと、呼び出し側が Att を保存してから welcome() を呼ぶ
   */
  admit(sock: Sock, role: 'host' | 'guest', token: string | null, now: number): Att | null {
    if (role === 'host') {
      if (!token) {
        sock.close(CLOSE_TAKEN, 'no token');
        return null;
      }
      const cur = this.host(sock);
      const mine = this.memo.token === token;
      if (cur && !mine) {
        sock.close(CLOSE_TAKEN, 'taken');
        return null;
      }
      const held = this.memo.token !== null && this.memo.hostLeftAt !== null && now - this.memo.hostLeftAt < HOLD_MS;
      if (!cur && held && !mine) {
        sock.close(CLOSE_TAKEN, 'held');
        return null;
      }
      // 同じホストが入り直した：古いつながりは閉じる
      if (cur) cur.sock.close(CLOSE_REPLACED, 'replaced');
      // 前のホストとつながっていた友達は、新しいホストを知らない。いったん閉じて入り直してもらう
      // （友達の端末は自動でつなぎ直し、同じ席に戻る）
      for (const p of this.peers()) if (p.att.role === 'guest') p.sock.close(CLOSE_HOST_GONE, 'host back');
      this.memo.token = token;
      this.memo.hostLeftAt = null;
      this.saveMemo();
      return { role: 'host' };
    }
    if (!this.host(sock)) {
      sock.close(CLOSE_NOT_FOUND, 'no room');
      return null;
    }
    return { role: 'guest', id: this.newId() };
  }

  /** 受け入れたあとの挨拶 */
  welcome(sock: Sock, att: Att): void {
    sock.send(JSON.stringify({ k: 'ok' }));
    if (att.role === 'guest') this.host()?.sock.send(JSON.stringify({ k: 'open', id: att.id }));
  }

  message(from: Peer, text: string): void {
    if (text.length > MAX_MESSAGE) return;
    let m: unknown;
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof m !== 'object' || m === null) return;
    const msg = m as { k?: unknown; id?: unknown; d?: unknown };
    if (from.att.role === 'guest') {
      if (msg.k !== 'msg') return;
      this.host()?.sock.send(JSON.stringify({ k: 'msg', id: from.att.id, d: msg.d }));
      return;
    }
    if (typeof msg.id !== 'string') return;
    const to = this.guest(msg.id);
    if (!to) return;
    if (msg.k === 'msg') to.sock.send(JSON.stringify({ k: 'msg', d: msg.d }));
    else if (msg.k === 'close') to.sock.close(1000, 'closed by host');
  }

  /** つながりが切れた */
  closed(from: Peer, now: number): void {
    if (from.att.role === 'guest') {
      const id = from.att.id;
      this.host()?.sock.send(JSON.stringify({ k: 'close', id }));
      return;
    }
    // 入れ替わりで閉じた古いホストなら何もしない
    if (this.host(from.sock)) return;
    this.memo.hostLeftAt = now;
    this.saveMemo();
    // 友達には知らせて閉じる（友達の端末は自動でつなぎ直し、ホストが戻れば同じ席に戻る）
    for (const p of this.peers()) if (p.att.role === 'guest') p.sock.close(CLOSE_HOST_GONE, 'host gone');
  }
}
