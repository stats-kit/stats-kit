import { expect, test } from '@playwright/test';
import { checkLayout } from './layout.ts';

/*
 * The layout check itself, on hand-made pages: it must report what it is meant to report, and only that. Squeezed text (rule 8) here;
 * the other rules are exercised by the real pages in layout.spec.ts.
 */
const squeezed = async (page: import('@playwright/test').Page) =>
  (await checkLayout(page)).filter((d) => d.kind === 'squeezed');

test.describe('layout check: squeezed text', () => {
  test('reports a heading and a sentence reduced to a narrow column by their neighbour, and a word broken in a cell too narrow', async ({ page }) => {
    await page.setContent(`<main style="font: 16px sans-serif">
      <div style="display:grid;grid-template-columns:minmax(0,1fr) auto;width:330px"><h2 style="margin:0;overflow-wrap:anywhere">Texts</h2>
        <div style="display:flex;gap:8px">${'<button style="min-width:40px">EN</button>'.repeat(7)}</div><p style="margin:0;overflow-wrap:anywhere">Written in English</p></div>
      <span id="cell" style="display:block;width:24px;overflow-wrap:anywhere;font-size:20px">Location</span></main>`);
    const d = await squeezed(page);
    expect(d.map((x) => x.a.sel)).toEqual([expect.stringContaining('h2 "Texts"'), expect.stringContaining('p "Written in English"'), expect.stringContaining('span#cell')]);
    expect(d[0]!.detail).toMatch(/the word "Texts" takes \d+ lines: text area \d+ px wide, [\d.]+ characters per line \(6 at least\)/);
  });

  test('does not report what is normal: long word or address broken in long pieces, short words, text on one line', async ({ page }) => {
    await page.setContent(`<main style="font: 16px sans-serif">
      <p style="width:150px;overflow-wrap:anywhere">Krankenversicherungsleistungen</p>
      <p style="width:30px;overflow-wrap:anywhere">An at</p>
      <p style="width:200px;overflow-wrap:anywhere">See https://www.example.com/admin/statistics</p>
      <h2>Heading on one line</h2></main>`);
    expect(await squeezed(page)).toEqual([]);
  });

  test('can be turned off', async ({ page }) => {
    await page.setContent(`<main><span style="display:block;width:24px;overflow-wrap:anywhere;font-size:20px">Location</span></main>`);
    expect((await checkLayout(page, 'main', 0)).filter((d) => d.kind === 'squeezed')).toEqual([]);
  });
});
