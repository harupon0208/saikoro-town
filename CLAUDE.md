# サイコロタウン

仕様は SPEC.md。12章の実装ステップの順に進める。

## 進み具合
- ステップ1（ロジック + テスト）完了
- ステップ2（最低限のUI）完了：`src/ui/`。CPU対戦・途中保存・開始／終了画面も前倒しで入れた
- ステップ4（見た目）実装済み・ユーザーの確認待ち
  - 見た目はユーザーのスマホ用モックに合わせた（SPEC 10章の配色・タブ）。768px以上はPC用の配置
  - アニメーション：`src/ui/anim/timeline.ts` がイベントをコマ（Step）に分け、`viewAt` で再生中の画面の状態を出す。演出は `anim/Effects.tsx`
  - カード絵・テーマ画像：`build/assetManifest.ts`（Viteプラグイン）が `public/cards` と `public/theme` の一覧を `virtual:assets` として渡す
  - 設定（アニメーション速度 ふつう/はやい/なし）は `saikoro-town:settings` に保存
  - 2回目の改善（ユーザー依頼：サイコロをリアルに・残り枚数・もっとアニメーション）
    - 立体サイコロ：`anim/dice.ts` が目→回転を計算（行列で検証する単体テストあり）、`components/Die.tsx` が投げ込み＋跳ねる
    - 市場のカードに「残りN」（2枚以下はオレンジ、0は赤の「売り切れ」）
    - 追加の演出は `src/ui/anim.css`（app.css の後に読み込んで上書き）。山なりのコイン、カードの絵が飛ぶ、発動カードの吹き出し、ランドマーク完成のお祝い、自分の番の金色の帯、ゾロ目の札、開始画面の回るサイコロなど
  - 3回目の改善（ユーザー依頼：「全体的に早く進んでしまう」→ ひとつひとつをゆっくり）
    - さらに「まだ早い」と言われ、もう一段遅くした（`BASE_MS`：サイコロ1.9秒、収入1.3秒、建設1.2秒、手番1.3秒、ランドマーク2.6秒）。CPUの間は1.3秒（SPEC 9章の0.6〜1秒より長い。ユーザー希望）。「はやい」は係数0.25
    - サイコロはコマの7割で止まり（`Die.tsx` の `LAND_AT`）、合計が出て残りは読む時間
    - 収入のコマは「カードが光る → コインが飛ぶ → 届いて数字が増える・+1」を順に見せる（`timeline.ts` の `coinTiming`）
    - 再生中はサイコロ欄に「ハルがパン屋を建てた」などの一言（`anim/caption.ts`）
    - CPU の考え中：サイコロ欄に「ハルが考え中」＋跳ねる点、サイコロが手の中で揺れる
    - CPU は建てる前に市場のカードを約1.1秒指し示す（金色の点線・「ハルが選んだ！」。`App.tsx` の `cpuPick`、時間は `settings.ts` の `cpuPickMs`）。`?cpuDelay=` を付けた e2e では出ない（`open(page, { cpuDelay: null })` で本番と同じ）
    - 手番が回ってきた人の欄がぴょんと跳ねる
    - 相手の欄（画面の上）では「+1」は数字の下、発動カードの吹き出しは数字の左に出す（ヘッダーに隠れない・数字を隠さない）
- 4回目の改善（ユーザー依頼：効果音・もっとアニメーション・高級感）
  - 効果音は Web Audio で合成（音声ファイルなし。ユーザー選択）。最初からオン、⚙で オン/オフ と音量（`Settings.sound` / `volume`、古い保存は初期値で補う）
    - `src/ui/sound/cues.ts`：コマ → 「どの音を何ミリ秒目に」（単体テストあり）。`sound/synth.ts`：音の合成と再生。最初のタップで AudioContext を準備
    - `App.tsx` がコマの開始ごとに予約。タップで飛ばしたら未再生の音も止める（自然に次のコマへ進むときは余韻を切らない）。アニメ「なし」は同じ音を1回ずつまとめて鳴らす
    - スマホ対策（`installUnlock`）：iPhone は指を離したとき（touchend / pointerup / click）でないと音の許可が出ないので、それらでも準備し、無音を1回鳴らす。iPhone の消音スイッチで Web Audio が消えるため、iOS だけ無音の `<audio>` をループ再生して「再生」扱いにする（`navigator.audioSession` も対応していれば 'playback'）。画面を離れたら止める。実機では未確認
    - 開発サーバーでは鳴らした音の名前が `window.__sfxLog` に残る（`e2e/sound.spec.ts`）
  - 高級感は `src/ui/luxe.css`（最後に読み込む）。方向は「今の緑を磨く」（ユーザー選択）：卓の照明とふちの暗さ、木目＋真鍮の帯、金の箔押しタイトル、パネル・カードの内側の金の細線、カードに光が流れる、刻印の金貨、真鍮のボタン、光の粒（`Effects.tsx` の `Ambience`）、開始画面の飾り線
  - `.prompt .btn.gold` の光の筋は真鍮の背景に重ねてある（背景画像を上書きすると透明になるので注意）
- オンライン対戦（2026-11-18。SPEC 13章。ユーザー選択：ホストの端末が親になる方式・サーバーなし）
  - `src/net/`：`lobby.ts`（部屋コード・参加・席・自分の席の操作か。純粋関数）、`protocol.ts`（メッセージと形の確認）、`room.ts`（`HostRoom` / `GuestRoom`。両方が4秒ごとに ping→pong。友達はホストから20秒・ホストは友達から45秒何も届かなければ通信切れ。自分のタイマーが止まっていた＝端末が眠っていたら数え直す。`wake()` は画面に戻ったとき App が呼ぶ。友達側は App が2分間自動でつなぎ直す）、`relayCore.ts`（中継サーバーの受け渡しの中身。Cloudflare に依存しない。テストあり）、`config.ts`（`RELAY_URL`。空なら PeerJS）、`stats.ts`（getStats から直接／中継・往復時間を読む `readStats`。見出しの 📶 札は `ui/NetBadge.tsx`）、`transport.ts`（PeerJS。開発サーバーで `?net=local` なら BroadcastChannel で同じブラウザのタブどうし）
  - ホストが applyAction・サイコロ・CPU を持ち、状態とイベントを配る。友達は操作を送り、届いた状態を再生するだけ。`Player.owner` が席の持ち主（ホストは `'host'`、友達はタブごとの ID＝sessionStorage）
  - `App.tsx`：状態は `authRef`（正しい最新）と `shown`（再生し終えたところ）に分け、再生中に届いた変化は `queueRef` に溜めて順に再生する
  - オンラインのゲームは途中保存しない。ホストが閉じたら部屋は終わる。友達は同じコードで入り直せば席に戻れる
  - 招待リンク `?room=1234`。⚙ に「部屋を出る」
  - e2e：`e2e/online.spec.ts`（2タブ・`?net=local`）。本物の PeerJS は `ONLINE_REAL=1 npx playwright test e2e/online-real.spec.ts --project=desktop`（ネットが必要。普段はスキップ）
- 港の拡張（2026-11-18。SPEC 14章。ユーザー依頼「バージョンごとに分けられるように」）
  - カード・ランドマークに `expansion`、使うものは `optionsOf(state)` → `facilityIdsFor` / `landmarkIdsFor`。画面のランドマーク一覧は `playerLandmarks(p)`（`LANDMARK_IDS` を直接使わない）
  - 市場10種類は `src/game/market.ts`。山札は作るときに混ぜておき、補充は先頭から引くだけ（建設で乱数を使わない）
  - 開始画面とオンラインの部屋のバージョン選択は `src/ui/OptionsPicker.tsx`。部屋の設定は `room` メッセージで友達に届く
  - テスト：`src/game/harbor.test.ts`（各カード・港・空港・市場・CPU同士120ゲーム）、`timeline.test.ts` の再生一致、`e2e/harbor.spec.ts`
  - CPU は港・空港も建て、港の+2は「コインが増えるなら足す」。強さの調整はしていない
  - マグロ漁船：出目が決まって（港の+2も決めて）マグロ漁船が動くなら、フェーズ `tuna` で止まり、手番の人が `TUNA` で2個振る。振った目は `GameState.tunaDice`（その手番のあいだ残り、サイコロ欄の下に小さく出る）
  - ルール説明ページ：`public/rules/basic.html（基本の遊び方）・public/rules/harbor.html`（React を使わない1枚のHTML。公開サイトの /saikoro-town/rules/harbor.html）。開始画面の「ルールを見る」と、港の拡張のゲーム中の ⚙ から開く
- 出目表（2026-11-19。ユーザー依頼）：目ごとに動くカード（処理の順）・持っている人と枚数・その目が出る確率。今の目の行を金枠。スマホは下のタブ「出目表」、PCは右上の欄を「ログ／出目表」で切り替え。中身は `src/ui/rolls.ts`、画面は `components/RollTable.tsx`（狭い欄ではコンテナクエリで持ち主を名前の下に）
- ルールは元の基本セットと照合済み（2026-11-18 に外部資料で再確認：カード15種・ランドマーク・処理順・赤は逆回り・払えない分は免除・紫は1人1枚・同じカードは枚数ぶん発動）。解釈で決めた点：電波塔の振り直しは同じ個数で、振り直した目を必ず使う（カード15種の色・目・コスト・収入・在庫、ランドマーク4種、処理順、モールの対象、払えない時の扱い）
- 公開済み：https://harupon0208.github.io/saikoro-town/ （リポジトリ harupon0208/saikoro-town。`main` に push すると自動でテスト→ビルド→公開。コミットの作者は harupon0208 と noreply アドレス）
- スマホ（同じWi-Fi）で試すときは開発サーバーを `npx vite --port 5173 --strictPort --host` で起動する
- 次はステップ3（CPU）とステップ5（仕上げ：ルール説明・早送り・もう一回）。CPUの強さの調整はユーザーが後で考える（こちらから提案しない）

## テスト
- `npm test`：Vitest（ゲームロジック・アニメーションの台本・設定・画像一覧）。デプロイ前に CI でも走る
- `npm run e2e`：Playwright で画面を実際に操作する（PC と スマホ幅）。ブラウザはPCの Edge（`channel: 'msedge'`）。CI では走らせていない
  - 開発サーバーだけ `?cpuDelay=0` で CPU の間を変えられる（テスト用）
  - e2e は `Math.random` を固定して出目を決め、保存データを直接入れて場面を作る（`e2e/helpers.ts`）
  - 一瞬しか出ない演出（「+1」など）は `expect().toHaveText` だと見逃す（ポーリング間隔が最大1秒）。`locator.waitFor` で待つ
- 変更したら両方を通してから報告する

## 決まっていること（SPECにない／SPECから変えた点）
- `createGame({ seats: [{name, isHuman}] }, rng)`。手番順は players 配列をシャッフルして決める
- 駅がなくても `CHOOSE_DICE(count:1)` を必ずはさむ
- 電波塔がなければ `rolled` フェーズは飛ばす
- テレビ局は2人戦なら自動で相手から取る
- ビジネスセンターは交換できる相手がいなければ自動でスキップする
- `GameState.turn` を追加（遊園地の追加手番では増えない）
- 保存データは `{version:1, state}` で包む（`src/game/save.ts`）
- `COINS_MOVED` の `to` は `'bank'` も可（建設の支払い）
- 不正な操作は `applyAction` が例外を投げる
- カード絵は市場・自分の街のカードに常に出す（画像がなければ絵文字）。絵の枠の高さは固定して、どんな画像でもカードの形が崩れないようにする（ユーザー確認済み）
- 建設はカードをタップ→詳細の「建てる」ボタンで行う。「何も買わない」はサイコロ欄に置く
- 再生中のタップは「その演出を飛ばす」だけで、ボタンなどの操作にはならない
- 端末の「視差効果を減らす」がオンなら、速さ「ふつう」は「はやい」扱いにし、動き（揺れ・飛ぶ・紙吹雪）は CSS で止める

## 進め方の約束
- 仕様で曖昧なところは勝手に決めずに質問する
- 各ステップが終わったら報告して止まる
- `src/game/` は React に依存させない。すべての操作は Action → applyAction を通す

## 中継サーバー（relay/）
- Cloudflare Workers + Durable Objects。`relay/src/index.ts` は入口と Room（Durable Object）で、受け渡しの中身は `src/net/relayCore.ts`
- 自分のPCで動かす：`npm --prefix relay run dev`（http://127.0.0.1:8787）。開発サーバーで `?relay=ws://127.0.0.1:8787` を付けるとそれにつなぐ。e2e は playwright.config.ts が自動で起動する（`e2e/online-relay.spec.ts`）
- 本番に置く：`cd relay && npx wrangler deploy`（Cloudflare アカウントでログインが必要）。置いた URL を `src/net/config.ts` の `RELAY_URL` に書く
