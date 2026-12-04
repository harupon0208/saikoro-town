import { describe, expect, it } from 'vitest';
import {
  CLOSE_HOST_GONE,
  CLOSE_NOT_FOUND,
  CLOSE_REPLACED,
  CLOSE_TAKEN,
  HOLD_MS,
  type Peer,
  RelayRoom,
  type Sock,
} from './relayCore';

class FakeSock implements Sock {
  sent: unknown[] = [];
  closedWith: number | null = null;
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close(code: number) {
    this.closedWith = code;
  }
}

/** 部屋1つ分。つながった人を覚えておき、閉じた人は外す（Cloudflare の getWebSockets の代わり） */
function room() {
  const peers: Peer[] = [];
  let n = 0;
  const r = new RelayRoom(
    () => peers.filter((p) => (p.sock as FakeSock).closedWith === null),
    { token: null, hostLeftAt: null },
    () => {},
    () => `g${++n}`,
  );
  const connect = (role: 'host' | 'guest', token: string | null = null, now = 0) => {
    const sock = new FakeSock();
    const att = r.admit(sock, role, token, now);
    const peer = att ? { sock, att } : null;
    if (peer) {
      peers.push(peer);
      r.welcome(sock, peer.att);
    }
    return { sock, peer };
  };
  const drop = (peer: Peer, now = 0) => {
    (peer.sock as FakeSock).closedWith ??= 1006;
    r.closed(peer, now);
  };
  return { r, connect, drop };
}

describe('中継サーバー', () => {
  it('ホストが部屋を開き、友達が入ると、メッセージを受け渡す', () => {
    const { r, connect } = room();
    const h = connect('host', 'T');
    expect(h.sock.sent).toEqual([{ k: 'ok' }]);
    const g = connect('guest');
    expect(g.sock.sent).toEqual([{ k: 'ok' }]);
    expect(h.sock.sent.at(-1)).toEqual({ k: 'open', id: 'g1' });

    r.message(g.peer!, JSON.stringify({ k: 'msg', d: { t: 'hello' } }));
    expect(h.sock.sent.at(-1)).toEqual({ k: 'msg', id: 'g1', d: { t: 'hello' } });
    r.message(h.peer!, JSON.stringify({ k: 'msg', id: 'g1', d: { t: 'state' } }));
    expect(g.sock.sent.at(-1)).toEqual({ k: 'msg', d: { t: 'state' } });
    // ホストが閉じれば、その友達だけ閉じる
    r.message(h.peer!, JSON.stringify({ k: 'close', id: 'g1' }));
    expect(g.sock.closedWith).toBe(1000);
  });

  it('友達どうしは混ざらない（ホストは相手を id で選ぶ）', () => {
    const { r, connect } = room();
    const h = connect('host', 'T');
    const a = connect('guest');
    const b = connect('guest');
    r.message(h.peer!, JSON.stringify({ k: 'msg', id: 'g2', d: 'だけ' }));
    expect(b.sock.sent.at(-1)).toEqual({ k: 'msg', d: 'だけ' });
    expect(a.sock.sent).toEqual([{ k: 'ok' }]);
  });

  it('ホストのいない部屋には入れない', () => {
    const { connect } = room();
    const g = connect('guest');
    expect(g.peer).toBeNull();
    expect(g.sock.closedWith).toBe(CLOSE_NOT_FOUND);
  });

  it('別の人が同じ部屋コードでホストになろうとしたら断る', () => {
    const { connect } = room();
    connect('host', 'T');
    const other = connect('host', 'X');
    expect(other.sock.closedWith).toBe(CLOSE_TAKEN);
  });

  it('友達が切れたらホストに知らせる', () => {
    const { connect, drop } = room();
    const h = connect('host', 'T');
    const g = connect('guest');
    drop(g.peer!);
    expect(h.sock.sent.at(-1)).toEqual({ k: 'close', id: 'g1' });
  });

  it('ホストが切れたら友達を閉じる。同じホストは10分以内なら同じ部屋に戻れ、他の人は使えない', () => {
    const { connect, drop } = room();
    const h = connect('host', 'T');
    const g = connect('guest');
    drop(h.peer!, 1000);
    expect(g.sock.closedWith).toBe(CLOSE_HOST_GONE);
    // そのあいだ、友達は入れない（つなぎ直しを続ける）
    expect(connect('guest').sock.closedWith).toBe(CLOSE_NOT_FOUND);
    expect(connect('host', 'X', 2000).sock.closedWith).toBe(CLOSE_TAKEN);
    const back = connect('host', 'T', 3000);
    expect(back.peer).not.toBeNull();
    expect(connect('guest').peer).not.toBeNull();
  });

  it('10分たったら部屋コードは空く', () => {
    const { connect, drop } = room();
    const h = connect('host', 'T');
    drop(h.peer!, 0);
    expect(connect('host', 'X', HOLD_MS + 1).peer).not.toBeNull();
  });

  it('同じホストが、古いつながりが残っているうちに入り直したら、古いほうを閉じ、友達には入り直してもらう', () => {
    const { connect, drop } = room();
    const h = connect('host', 'T');
    const g = connect('guest');
    const h2 = connect('host', 'T');
    expect(h.sock.closedWith).toBe(CLOSE_REPLACED);
    // 新しいホストは前の友達を知らないので、友達は閉じる（自動で入り直してくる）
    expect(g.sock.closedWith).toBe(CLOSE_HOST_GONE);
    drop(h.peer!);
    expect(h2.peer).not.toBeNull();
    expect(connect('guest').peer).not.toBeNull();
  });

  it('おかしなメッセージは無視する', () => {
    const { r, connect } = room();
    const h = connect('host', 'T');
    const g = connect('guest');
    r.message(g.peer!, 'not json');
    r.message(g.peer!, JSON.stringify({ k: 'open', id: 'g9' }));
    r.message(h.peer!, JSON.stringify({ k: 'msg', id: 'nobody', d: 1 }));
    r.message(g.peer!, JSON.stringify({ k: 'msg', d: 'x'.repeat(600 * 1024) }));
    expect(h.sock.sent).toEqual([{ k: 'ok' }, { k: 'open', id: 'g1' }]);
  });
});
