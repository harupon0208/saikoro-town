import { expect, test } from '@playwright/test';
import { open } from './helpers';

test('開始画面の「遊び方を見る」で、基本ルールの説明ページが開く（サイトに置いてあるページ）', async ({ page, context, isMobile }) => {
  await open(page, { speed: 'none' });
  const [rules] = await Promise.all([context.waitForEvent('page'), page.getByRole('link', { name: '遊び方を見る' }).click()]);
  await expect(rules).toHaveTitle('遊び方｜サイコロタウン');
  await expect(rules.getByRole('heading', { name: '🎲 遊び方' })).toBeVisible();
  // 15種類の施設。色でしぼりこめる
  await expect(rules.locator('#card-list .card')).toHaveCount(15);
  await rules.getByRole('button', { name: '紫', exact: true }).click();
  await expect(rules.locator('#card-list .card:visible')).toHaveCount(3);
  // 目と確率の表：2個振りの7は17%
  await expect(rules.locator('.prob tbody tr').nth(6)).toContainText('17%');
  // 横にはみ出さない
  const overflow = await rules.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await rules.getByRole('button', { name: 'すべて' }).click();
  await rules.screenshot({ path: `test-results/rules-basic-${isMobile ? 'mobile' : 'desktop'}.png`, fullPage: true });
  // 港の拡張のページへ行ける
  await rules.locator('footer').getByRole('link', { name: '港の拡張のルール' }).click();
  await expect(rules).toHaveTitle('港の拡張ルール｜サイコロタウン');
});

test('ゲーム中の設定からも「遊び方を見る」が開ける', async ({ page }) => {
  await open(page, { speed: 'none' });
  await page.getByRole('button', { name: 'スタート' }).click();
  await page.getByRole('button', { name: '設定' }).click();
  await expect(page.getByRole('link', { name: '🎲 遊び方を見る' })).toHaveAttribute('href', /rules\/basic\.html$/);
});
