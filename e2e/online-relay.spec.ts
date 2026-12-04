import { type Browser, type Page, expect, test } from '@playwright/test';

// 中継サーバー（relay/ を自分のPCで動かしたもの。playwright.config.ts が起動する）を通してのオンライン対戦。
// ホストと友達は別々のブラウザ（別の端末のつもり）。部屋コードは毎回ちがうので、画面から読む。
// E2E_RELAY=wss://... を付けると、本番の中継サーバーで試せる
const RELAY = process.env.E2E_RELAY ?? 'ws://127.0.0.1:8787';

async function device(browser: Browser) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem('saikoro-town:settings', JSON.stringify({ speed: 'fast', sound: false }));
    // 回線が切れたことにするため、作った WebSocket を覚えておく
    const W = window.WebSocket;
    const all: WebSocket[] = [];
    (window as unknown as { __ws: WebSocket[] }).__ws = all;
    window.WebSocket = class extends W {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        all.push(this);
      }
    };
  });
  return { ctx, page, errors };
}

async function joinAs(g: Page, code: string, name: string) {
  await g.goto(`./?relay=${RELAY}&cpuDelay=0&room=${code}`);
  await g.getByLabel('あなたの名前').fill(name);
  await g.getByRole('button', { name: '参加する' }).click();
}

async function startTwo(browser: Browser) {
  const host = await device(browser);
  const guest = await device(browser);
  const h = host.page;
  await h.goto(`./?relay=${RELAY}&cpuDelay=0`);
  await h.getByRole('button', { name: '部屋を作る' }).click();
  const code = (await h.getByTestId('room-code').textContent({ timeout: 15000 }))!.trim();
  expect(code).toMatch(/^\d{4}$/);
  await joinAs(guest.page, code, 'アキ');
  await expect(h.getByTestId('members')).toContainText('アキ');
  await h.getByRole('button', { name: '2人' }).click();
  await h.getByRole('button', { name: 'スタート' }).click();
  await expect(guest.page.getByTestId('table')).toBeVisible();
  return { host, guest, code };
}

/** その端末の、いま開いているサーバーとのつながりを切る（回線が一瞬切れた） */
async function cutLine(p: Page) {
  const n = await p.evaluate(() => {
    const open = (window as unknown as { __ws: WebSocket[] }).__ws.filter(
      // 中継サーバーとのつながりだけ（開発サーバーの WebSocket は切らない）
      (w) => w.readyState === WebSocket.OPEN && w.url.includes('/room/'),
    );
    for (const w of open) w.close(4999, 'test');
    return open.length;
  });
  expect(n).toBeGreaterThan(0);
}

/** 先手の人が1個振って何も買わずに終える → もう一人の番になる */
async function playOneTurn(a: Page, b: Page) {
  const aFirst = await a.getByRole('button', { name: '1個振る' }).isVisible().catch(() => false);
  const [first, second] = aFirst ? [a, b] : [b, a];
  await first.getByRole('button', { name: '1個振る' }).click({ timeout: 15000 });
  // 振った結果がホストから戻ってくるまで待つ（友達の画面は、ホストを通ってから変わる）
  const done = first.getByRole('button', { name: '何も買わない' });
  await expect(done).toBeVisible({ timeout: 15000 });
  const total = (await first.getByTestId('dice-total').textContent())!.trim();
  await expect(second.getByTestId('dice-total')).toHaveText(total);
  await done.click();
  await expect(second.getByRole('button', { name: '1個振る' })).toBeVisible({ timeout: 15000 });
}

test.describe('中継サーバー経由のオンライン対戦', () => {
  test('部屋を作って友達が入り、サーバーを通して遊べる。📶 は「サーバー」と往復時間', async ({ browser }) => {
    const { host, guest } = await startTwo(browser);
    await playOneTurn(host.page, guest.page);
    await expect(guest.page.getByTestId('net-badge')).toHaveAttribute('aria-label', /サーバー \d+ms/, { timeout: 15000 });
    await expect(host.page.getByTestId('net-badge')).toHaveAttribute('aria-label', /サーバー1/);
    expect(host.errors).toEqual([]);
    expect(guest.errors).toEqual([]);
    await host.ctx.close();
    await guest.ctx.close();
  });

  test('友達が再読み込みしても、同じ部屋コードで入り直せば自分の席に戻れる', async ({ browser }) => {
    const { host, guest, code } = await startTwo(browser);
    const g = guest.page;
    await g.reload();
    await expect(host.page.getByText('通信切れ').first()).toBeVisible();
    await joinAs(g, code, 'アキ');
    await expect(g.getByTestId('table')).toBeVisible();
    await expect(g.locator('.my-bar')).toHaveAttribute('aria-label', /アキ/);
    await expect(host.page.getByText('通信切れ')).toHaveCount(0);
    await playOneTurn(host.page, g);
    await host.ctx.close();
    await guest.ctx.close();
  });

  test('回線が一瞬切れても（友達・ホストとも）、自動でつながり直して続けられる', async ({ browser }) => {
    const { host, guest } = await startTwo(browser);
    const h = host.page;
    const g = guest.page;

    // 友達の回線が切れる → 自動で入り直す
    await cutLine(g);
    await expect(h.getByTestId('net-badge')).toHaveAttribute('aria-label', /切断1/, { timeout: 10000 });
    await expect(g.getByRole('status', { name: '通信' })).toHaveCount(0, { timeout: 20000 });
    await playOneTurn(h, g);

    // ホストの回線が切れる → ホストは同じ部屋につなぎ直し、友達も入り直してくる
    await cutLine(h);
    await expect(g.getByRole('status', { name: '通信' })).toBeVisible();
    await expect(g.getByRole('status', { name: '通信' })).toHaveCount(0, { timeout: 30000 });
    await expect(h.getByText('通信切れ')).toHaveCount(0, { timeout: 15000 });
    await playOneTurn(h, g);
    // 切れた回数が 📶 に出る
    await expect(h.getByTestId('net-badge')).toHaveAttribute('aria-label', /切断2/, { timeout: 10000 });
    expect(host.errors).toEqual([]);
    expect(guest.errors).toEqual([]);
    await host.ctx.close();
    await guest.ctx.close();
  });

  test('ない部屋コードはエラー。始まった部屋に別の人は入れない', async ({ browser }) => {
    const late = await device(browser);
    await joinAs(late.page, '0001', 'ベン');
    await expect(late.page.getByRole('alert')).toContainText('見つかりません');
    const { host, guest, code } = await startTwo(browser);
    await joinAs(late.page, code, 'ベン');
    await expect(late.page.getByRole('alert')).toHaveText('このゲームはもう始まっています');
    await host.ctx.close();
    await guest.ctx.close();
    await late.ctx.close();
  });

  test('ホストが部屋を出たら、友達に知らせてタイトルへ戻れる', async ({ browser }) => {
    const { host, guest } = await startTwo(browser);
    await host.page.getByRole('button', { name: '設定' }).click();
    host.page.once('dialog', (d) => d.accept());
    await host.page.getByRole('button', { name: '部屋を出る' }).click();
    await expect(guest.page.getByText('ホストが部屋を閉じました')).toBeVisible();
    await guest.page.getByRole('button', { name: 'タイトルへ' }).click();
    await expect(guest.page.getByRole('button', { name: '部屋に入る' })).toBeVisible();
    await host.ctx.close();
    await guest.ctx.close();
  });
});
