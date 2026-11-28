import { expect, test } from '@playwright/test';
import { axe, noHorizontalScroll, pauseButton, ready } from './helpers.ts';

test.describe('on a phone', () => {
  for (const tab of ['', '#google', '#youtube']) {
    test(`full width without horizontal scrolling ${tab || '#statistics'}`, async ({ page }) => {
      await ready(page, `/${tab}`);
      await noHorizontalScroll(page);
      const button = page.locator('main .sk-seg button').first();
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(48);
    });
  }
  test('pause button of the live view: 48 px tap target', async ({ page }) => {
    await ready(page);
    const p = await pauseButton(page);
    expect(p.width).toBeGreaterThanOrEqual(48);
    expect(p.height).toBeGreaterThanOrEqual(48);
    expect(p.room).toBeGreaterThanOrEqual(8);
  });
  test('accessibility AA', async ({ page }) => {
    await ready(page, '/?theme=dark');
    expect(await axe(page)).toEqual([]);
  });
  test('German labels fit on a phone too', async ({ page }) => {
    await ready(page, '/?lang=de');
    await noHorizontalScroll(page);
  });
});
