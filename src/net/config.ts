// 通信の設定

/**
 * 中継サーバー（relay/ フォルダを Cloudflare に置いたもの）の場所。空なら PeerJS（前の方式）を使う。
 * ビルドのときに VITE_RELAY_URL で上書きできる
 */
export const RELAY_URL: string =
  import.meta.env.VITE_RELAY_URL ?? 'wss://saikoro-town-relay.saikoro-town-relay.workers.dev';
