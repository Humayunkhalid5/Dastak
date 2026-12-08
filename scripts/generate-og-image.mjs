#!/usr/bin/env node
/**
 * Regenerates the Dastak brand images from the master vector logo
 * (client/src/assets/dastak-mark.svg):
 *
 *   client/public/og-image.png            1200x630 link-preview card
 *   {client,admin}/public/favicon.svg     tab icon (copy of the mark)
 *
 * The PNG/ICO app icons (favicon-16x16/32x32, apple-touch-icon, icon-192,
 * icon-512, icon-maskable-512, favicon.ico) were rendered from the same SVG at
 * 1024px and downscaled with Pillow; redo that if the mark ever changes.
 *
 *   node scripts/generate-og-image.mjs
 *
 * Rendering uses a local headless Chrome/Edge (set CHROME_PATH to override).
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const markPath = join(root, 'client/src/assets/dastak-mark.svg');
const mark = readFileSync(markPath, 'utf8');

const chrome = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((p) => p && existsSync(p));
if (!chrome) throw new Error('No Chrome/Edge found. Set CHROME_PATH.');

const work = mkdtempSync(join(tmpdir(), 'dastak-brand-'));
writeFileSync(join(work, 'mark.svg'), mark);

function shoot(name, html, width, height, out) {
  const page = join(work, `${name}.html`);
  writeFileSync(page, html);
  const args = ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--window-size=${width},${height}`, `--screenshot=${out}`];
  execFileSync(chrome, [...args, pathToFileURL(page).href], { stdio: 'ignore' });
}

const ogHtml = `<html><head><style>
body{margin:0;width:1200px;height:630px;display:flex;flex-direction:column;align-items:center;justify-content:center;font-family:Inter,'Segoe UI',Arial,sans-serif;
background:radial-gradient(900px 500px at 50% 35%,#E3F2FA 0%,#F3F8FC 60%,#EAF2F9 100%);}
img{width:260px;height:260px;filter:drop-shadow(0 18px 30px rgba(31,54,93,.30))}
h1{margin:26px 0 0;font-size:84px;font-weight:800;letter-spacing:4px;color:#1F365D;line-height:1}
p{margin:18px 0 0;font-size:30px;color:#374C6B;font-weight:500}
.bar{position:absolute;left:0;right:0;bottom:0;height:8px;background:linear-gradient(90deg,#1F365D,#005A9C,#60C1E5)}
</style></head><body><img src="mark.svg"><h1>DASTAK</h1><p>Book local services. Track every job live.</p><div class="bar"></div></body></html>`;

shoot('og', ogHtml, 1200, 630, join(root, 'client/public/og-image.png'));

for (const app of ['client', 'admin']) copyFileSync(markPath, join(root, app, 'public/favicon.svg'));
copyFileSync(markPath, join(root, 'client/public/dastak-mark.svg'));
copyFileSync(markPath, join(root, 'admin/src/assets/dastak-mark.svg'));

console.log('Brand images written.');
