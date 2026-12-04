// つながり方の診断：WebRTC の getStats() から「直接」か「中継」か、往復にかかる時間を読む。React には依存しない

/**
 * direct = 端末どうしで直接、relay = WebRTC の中継サーバー（TURN）を通っている、
 * server = サイコロタウンの中継サーバー（Cloudflare）を通っている
 */
export type Route = 'direct' | 'relay' | 'server';

export interface LinkStats {
  route: Route;
  /** 往復にかかる時間（ミリ秒）。分からなければ null */
  rtt: number | null;
}

/** RTCStatsReport のうち使う部分（テストで作りやすいように） */
export interface StatsLike {
  forEach(cb: (s: Record<string, unknown>) => void): void;
  get(id: string): Record<string, unknown> | undefined;
}

/** いま使っている経路（候補のペア）を探して、直接か中継かを返す。まだ決まっていなければ null */
export function readStats(report: StatsLike): LinkStats | null {
  let pair: Record<string, unknown> | undefined;
  report.forEach((s) => {
    if (!pair && s.type === 'transport' && typeof s.selectedCandidatePairId === 'string') {
      pair = report.get(s.selectedCandidatePairId);
    }
  });
  // transport に書いていないブラウザ（Firefox など）は、候補のペアの印で探す
  if (!pair) {
    report.forEach((s) => {
      if (!pair && s.type === 'candidate-pair' && (s.selected === true || (s.nominated === true && s.state === 'succeeded'))) {
        pair = s;
      }
    });
  }
  if (!pair) return null;
  const local = typeof pair.localCandidateId === 'string' ? report.get(pair.localCandidateId) : undefined;
  const remote = typeof pair.remoteCandidateId === 'string' ? report.get(pair.remoteCandidateId) : undefined;
  const relay = local?.candidateType === 'relay' || remote?.candidateType === 'relay';
  const rtt = typeof pair.currentRoundTripTime === 'number' ? Math.round(pair.currentRoundTripTime * 1000) : null;
  return { route: relay ? 'relay' : 'direct', rtt };
}

/** 画面に出す診断。ホストは友達ごと、友達はホストとの1本 */
export interface NetInfo {
  role: 'host' | 'guest';
  peers: PeerNet[];
}

/** 画面に出す診断（相手ごと） */
export interface PeerNet {
  name: string;
  stats: LinkStats | null;
  /** このゲームで通信が切れた回数 */
  drops: number;
}
