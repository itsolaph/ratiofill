#!/usr/bin/env node
// Viewport-only shots after scrolling, for things a full-page capture can't
// show (sticky bars, focus states).
//
//   node scripts/shoot-viewport.mjs http://localhost:5191 ./shots/vp.png --width 390 --height 844 \
//     --scroll "#ticket" --offset 600 [--focus "input[name=sizeA]"] [--eval "<js>"] [--root .] [--wait 4000]
//
// Env: CHROME_PATH to the chromium binary. Prints a JSON line with what was shot.

import { createRequire } from "node:module";
import path from "node:path";

const argv = process.argv.slice(2);
const [url, out] = argv;
if (!url || !out) {
  console.error("usage: node shoot-viewport.mjs <url> <out.png> [--width n] [--height n] [--scroll sel] [--offset px] [--focus sel]");
  process.exit(2);
}
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
};
const width = Number(flag("width", 390));
const height = Number(flag("height", 844));
const scroll = flag("scroll", "");
const offset = Number(flag("offset", 0));
const focus = flag("focus", "");
const evalScript = flag("eval", "");
const wait = Number(flag("wait", 4000));
const root = path.resolve(flag("root", process.cwd()));

const require = createRequire(path.join(root, "package.json"));
const { chromium } = require("playwright-core");

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.goto(url, { waitUntil: "networkidle", timeout: 60000 });
  await page.waitForTimeout(wait);
  if (scroll) {
    await page.evaluate(
      ([selector, by]) => {
        const el = document.querySelector(selector);
        const top = el ? el.getBoundingClientRect().top + window.scrollY : 0;
        window.scrollTo({ top: top + by, behavior: "instant" });
      },
      [scroll, offset]
    );
  }
  // Optional page script, e.g. to open a <details> or draw a state for review.
  if (evalScript) await page.evaluate(evalScript);
  if (focus) await page.focus(focus);
  await page.waitForTimeout(400);
  await page.screenshot({ path: out });
  const metrics = await page.evaluate(() => ({
    scrollY: Math.round(window.scrollY),
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  console.log(JSON.stringify({ out, width, height, ...metrics }));
} finally {
  await browser.close();
}
