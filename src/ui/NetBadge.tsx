// オンライン対戦の通信の診断：見出しの小さな札（直接／中継）と、タップで開く詳しい表
import type { LinkStats, NetInfo } from '../net/stats';
import { Sheet } from './components/Sheet';

function routeLabel(s: LinkStats | null): string {
  if (!s) return '確認中';
  if (s.route === 'server') return 'サーバー';
  return s.route === 'relay' ? '中継' : '直接';
}

/** 見出しに出す短い札。友達は「直接 40ms」、ホストは「直接2・中継1」。切れたことがあれば回数も */
export function netSummary(net: NetInfo): { text: string; relay: boolean } {
  const drops = net.peers.reduce((n, p) => n + p.drops, 0);
  const relay = net.peers.some((p) => p.stats?.route === 'relay');
  let text: string;
  if (net.role === 'guest') {
    const s = net.peers[0].stats;
    text = routeLabel(s) + (s?.rtt != null ? ` ${s.rtt}ms` : '');
  } else {
    const count = (r: 'direct' | 'relay' | 'server') => net.peers.filter((p) => p.stats?.route === r).length;
    const parts = [];
    if (count('server') > 0) parts.push(`サーバー${count('server')}`);
    if (count('direct') > 0) parts.push(`直接${count('direct')}`);
    if (count('relay') > 0) parts.push(`中継${count('relay')}`);
    text = parts.join('・') || '確認中';
  }
  if (drops > 0) text += ` ・切断${drops}`;
  return { text, relay };
}

/** compact（スマホ）：見出しが狭いので 📶 と切れた回数だけ。色で直接（緑）／中継（橙） */
export function NetBadge({ net, compact, onClick }: { net: NetInfo; compact: boolean; onClick: () => void }) {
  const { text, relay } = netSummary(net);
  const drops = net.peers.reduce((n, p) => n + p.drops, 0);
  return (
    <button
      className={`net-badge${relay ? ' relay' : ''}${compact ? ' compact' : ''}`}
      onClick={onClick}
      aria-label={`通信のようす：${text}`}
      data-testid="net-badge"
    >
      {compact ? `📶${drops > 0 ? ` ${drops}` : ''}` : `📶 ${text}`}
    </button>
  );
}

export function NetSheet({ net, onClose }: { net: NetInfo; onClose: () => void }) {
  return (
    <Sheet onClose={onClose}>
      <h2>通信のようす</h2>
      <ul className="net-list" data-testid="net-list">
        {net.peers.map((p) => (
          <li key={p.name}>
            <b>{net.role === 'guest' ? `${p.name}（ホスト）` : p.name}</b>
            <span className={`net-route${p.stats?.route === 'relay' ? ' relay' : ''}`}>{routeLabel(p.stats)}</span>
            <span>{p.stats?.rtt != null ? `往復 ${p.stats.rtt}ms` : ''}</span>
            <span>切れた回数 {p.drops}回</span>
          </li>
        ))}
      </ul>
      <p className="note">
        <b>サーバー</b>：サイコロタウンの中継サーバー（Cloudflare）を通してやりとりしています。
        <br />
        <b>直接</b>：スマホどうしで直接やりとりしています。
        <br />
        <b>中継</b>：直接つながらない回線のため、無料の中継サーバー（海外）を通っています。
        中継のときによく切れるなら、中継サーバーを替えると良くなる見込みがあります。
      </p>
      <p className="note">5秒ごとに更新。切れた回数はこのゲームの中で数えています。</p>
    </Sheet>
  );
}
