/** The drawn code, read back from a screenshot by another program. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { encodeQr } from '../../src/shared/qr.ts';
import { readQr } from '../unit/read-qr.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ADDRESS = 'http://192.168.100.200:65534/play#K7QF2M9A';
const SOURCE = `
  import { qrPicture, qrSide } from './src/web/common/qr-picture.ts';
  window.draw = (code, max) => {
    const picture = qrPicture(code, 'Code for phones to join');
    const side = qrSide(code, max, window.devicePixelRatio);
    picture.style.cssText = 'position:absolute;left:0;top:0;width:' + side + 'px;height:' + side + 'px';
    document.body.replaceChildren(picture);
  };`;

test('the picture is sharp, white around the edge, named, and can be read', async (t) => {
  const { outputFiles: [script] } = await build({
    stdin: { contents: SOURCE, resolveDir: ROOT, loader: 'ts' }, bundle: true, write: false, format: 'iife',
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const dpr of [1, 1.25, 2]) {
    const page = await browser.newPage({ deviceScaleFactor: dpr, viewport: { width: 400, height: 400 } });
    await page.setContent('<body style="margin:0;background:#000">');
    await page.addScriptTag({ content: script?.text ?? '' });
    await page.evaluate(({ code }) => {
      (window as unknown as { draw(code: unknown, max: number): void }).draw(code, 256);
    }, { code: encodeQr(ADDRESS) });
    const picture = page.getByRole('img', { name: 'Code for phones to join' });
    const box = await picture.boundingBox();
    assert.ok(box && box.width === box.height && box.width <= 256 && box.width > 200);
    const { data, info } = await sharp(await page.screenshot()).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.equal(readQr(data, info.width, info.height), ADDRESS, `at ${dpr}`);

    const side = Math.round(box.width * dpr);
    const px = side / 41;
    const level = (x: number, y: number): number | undefined => data[(y * info.width + x) * info.channels];
    for (let at = 0; at < side; at += 1) {
      for (const edge of [0, 4 * px - 1, side - 4 * px, side - 1]) {
        assert.deepEqual([level(at, edge), level(edge, at)], [255, 255], `${at}, ${edge} at ${dpr}`);
      }
      for (let y = 0; y < side; y += 1) assert.ok([0, 255].includes(level(at, y) ?? -1), `grey at ${at}, ${y}, ${dpr}`);
    }
    await page.close();
  }
});
