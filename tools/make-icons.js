'use strict';
/* Renders the Alip app icons (the "peso p" on yellow) into public/icons/ with the real Bricolage font.
   Needs Playwright with Chromium (not a dependency of the app):  node tools/make-icons.js
   Re-run after changing the mark, then bump VERSION in public/sw.js. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const FONT = pathToFileURL(path.join(ROOT, 'public', 'fonts', 'bricolage-latin.woff2')).href;
const OUT = path.join(ROOT, 'public', 'icons');
const YELLOW = '#FFD60A';
const INK = '#131A3A';

/* size: canvas in px; glyph: how tall the p's ink (ascender of the bowl to the tail) may be, as a share of size. */
const ICONS = [
  { file: 'icon-192.png', size: 192, glyph: 0.66 },
  { file: 'icon-512.png', size: 512, glyph: 0.66 },
  { file: 'apple-touch-icon.png', size: 180, glyph: 0.64 },
  // Maskable: launchers may crop to a circle of 80 percent; keep the whole mark inside the centre 60 percent.
  { file: 'icon-maskable-512.png', size: 512, glyph: 0.50, box: 0.60 },
];

const page = `<!doctype html><html><head><style>
@font-face { font-family: Bricolage; src: url("${FONT}") format("woff2"); font-weight: 200 800; }
html, body { margin: 0; padding: 0; }
body { width: 1000px; height: 1000px; background: ${YELLOW}; position: relative; overflow: hidden; }
#mark { position: absolute; left: 0; top: 0; font-family: Bricolage; font-weight: 800; color: ${INK};
  font-size: 600px; line-height: 1; transform-origin: 0 0; }
.p { position: relative; display: inline-block; }
.bar { position: absolute; left: -0.11em; width: 0.40em; height: 0.055em; background: ${INK}; }
.b1 { top: 0.50em; } .b2 { top: 0.61em; }
</style></head><body><span id="mark"><span class="p">p<span class="bar b1"></span><span class="bar b2"></span></span></span></body></html>`;

/* Bounding box of all non-yellow pixels, read back from a canvas of the rendered page. */
async function inkBox(pg) {
  const shot = await pg.screenshot({ type: 'png', clip: { x: 0, y: 0, width: 1000, height: 1000 } });
  return pg.evaluate(async b64 => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
      const i = (y * c.width + x) * 4;
      if (d[i] < 140) { // yellow is bright red+green; the navy ink is dark
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
    return { x0, y0, x1: x1 + 1, y1: y1 + 1 };
  }, shot.toString('base64'));
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  try {
    const pg = await browser.newPage({ viewport: { width: 1000, height: 1000 } });
    // A file:// page may load the file:// font; setContent's about:blank may not.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alip-icons-'));
    const html = path.join(tmp, 'icon.html');
    fs.writeFileSync(html, page);
    await pg.goto(pathToFileURL(html).href);
    fs.rmSync(tmp, { recursive: true, force: true });
    await pg.evaluate(async () => { await document.fonts.load('800 600px Bricolage'); await document.fonts.ready; });
    if (!(await pg.evaluate(() => document.fonts.check('800 600px Bricolage')))) throw new Error('The font did not load.');
    // Put the mark well inside the page, then measure its ink.
    await pg.evaluate(() => { document.getElementById('mark').style.transform = 'translate(250px, 100px)'; });
    const box = await inkBox(pg);
    if (box.x1 <= box.x0) throw new Error('Nothing was drawn.');
    const w = box.x1 - box.x0, h = box.y1 - box.y0;

    for (const icon of ICONS) {
      const S = icon.size;
      // Scale so the taller side fits the glyph share (and the box share for maskable), then centre the ink box.
      let k = (icon.glyph * S) / h;
      if (icon.box) k = Math.min(k, (icon.box * S) / Math.max(w, h));
      const cx = box.x0 + w / 2, cy = box.y0 + h / 2;
      // The p's bowl carries the visual weight, so nudge the mark up a touch from the geometric centre.
      const tx = S / 2 - cx * k, ty = S / 2 - cy * k - S * 0.01;
      await pg.setViewportSize({ width: Math.max(S, 1000), height: Math.max(S, 1000) });
      await pg.evaluate(([x, y, k]) => {
        document.getElementById('mark').style.transform = `translate(${x}px, ${y}px) scale(${k}) translate(250px, 100px)`;
      }, [tx, ty, k]);
      await pg.screenshot({ path: path.join(OUT, icon.file), type: 'png', clip: { x: 0, y: 0, width: S, height: S } });
      console.log(`Wrote public/icons/${icon.file} (${S}x${S}).`);
    }
  } finally {
    await browser.close();
  }
})().catch(err => { console.error('Could not make the icons:', err.message); process.exit(1); });
