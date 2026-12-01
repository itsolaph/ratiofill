#!/usr/bin/env node
// Shoot a page at desktop + mobile, sliced into viewport-height frames, and report
// horizontal overflow. Slices (not one tall PNG) because a 390x4000 image downscales
// to ~97px wide in vision and every defect disappears.
//
//   node scripts/shoot-page.mjs http://127.0.0.1:5173 ./shots --root .
//
// Options: --root <dir with playwright-core in node_modules> (default cwd)
//          --wait <ms> settle time after load (default 2500)
//          --widths 1440x900,390x844
//          --slice <max frames per width> (default 6)
// Env:     CHROME_PATH to force a chromium binary.
// Prints one JSON line per width: {width, scrollWidth, clientWidth, overflow, frames:[...]}

import { createRequire } from 'node:module';
import { mkdirSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const argv = process.argv.slice(2);
const url = argv[0];
if (!url) {
  console.error('usage: node shoot-page.mjs <url> [outDir] [--root dir] [--wait ms] [--widths 1440x900,390x844]');
  process.exit(2);
}
const flag = (name, dflt) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const outDir = argv[1] && !argv[1].startsWith('--') ? argv[1] : './shots';
const root = path.resolve(flag('root', process.cwd()));
const wait = Number(flag('wait', 2500));
const maxFrames = Number(flag('slice', 6));
const viewports = flag('widths', '1440x900,390x844')
  .split(',')
  .map((s) => s.split('x').map(Number));

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const base = path.join(os.homedir(), '.cache/ms-playwright');
  try {
    const dirs = readdirSync(base)
      .filter((d) => d.startsWith('chromium-'))
      .sort()
      .reverse();
    for (const d of dirs) {
      for (const rel of ['chrome-linux64/chrome', 'chrome-linux/chrome', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium']) {
        const p = path.join(base, d, rel);
        if (existsSync(p)) return p;
      }
    }
  } catch {}
  for (const p of ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']) {
    if (existsSync(p)) return p;
  }
  throw new Error('no chromium binary found; set CHROME_PATH');
}

const require = createRequire(path.join(root, 'package.json'));
const { chromium } = require('playwright-core');

mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ executablePath: chromePath(), args: ['--no-sandbox'] });

try {
  for (const [w, h] of viewports) {
    const page = await browser.newPage({ viewport: { width: w, height: h } });
    const errors = [];
    page.on('response', (r) => {
      if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`);
    });
    await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(wait);
    // Let lazy media decode so frames are not blank.
    // Force loading="lazy" images to load first: decode() on an off-screen lazy image
    // never settles, which used to hang the whole run. Cap the wait at 5s regardless.
    await page.evaluate(() => {
      const imgs = Array.from(document.images).filter((i) => !i.complete);
      imgs.forEach((i) => { i.loading = 'eager'; });
      return Promise.race([
        Promise.all(imgs.map((i) => i.decode().catch(() => {}))),
        new Promise((r) => setTimeout(r, 5000)),
      ]);
    });

    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      scrollHeight: document.documentElement.scrollHeight,
    }));
    const frames = [];
    const count = Math.min(maxFrames, Math.ceil(metrics.scrollHeight / h));
    for (let i = 0; i < count; i++) {
      const file = path.join(outDir, `${w}-${i}.png`);
      await page.screenshot({
        path: file,
        fullPage: true, // clip is page-relative; without this, frames below the first viewport fail on headless-shell
        clip: { x: 0, y: i * h, width: w, height: Math.min(h, Math.max(1, metrics.scrollHeight - i * h)) },
      });
      frames.push(file);
    }
    console.log(JSON.stringify({
      width: w,
      ...metrics,
      overflow: metrics.scrollWidth - metrics.clientWidth,
      failedRequests: errors.slice(0, 20),
      frames,
      framesNotShot: Math.max(0, Math.ceil(metrics.scrollHeight / h) - count),
    }));
    await page.close();
  }
} finally {
  await browser.close();
}
