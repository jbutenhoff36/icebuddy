// Draws the source pictures for the store apps' icons and launch screens into assets/, from the same
// snowflake as public/icons/icon.svg. Then `npx @capacitor/assets generate` sizes them for Android and iOS.
// Run: node scripts/make-app-icons.mjs   (needs Playwright with Chromium installed)
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');

const root = new URL('..', import.meta.url).pathname;
const BLUE = '#1f5f8b', NAVY = '#0f3b57';
const flake = (scale, stroke = '#fff') => `<g fill="none" stroke="${stroke}" stroke-width="30" stroke-linecap="round" stroke-linejoin="round" transform="translate(256 256) scale(${scale})"><path d="M0-170V170M-147-85 147 85M147-85-147 85"/><path d="M-46-140 0-104 46-140M-46 140 0 104 46 140M-148-31-104-15-96-61M148 31 104 15 96 61M148-31 104-15 96-61M-148 31-104 15-96 61"/></g>`;
const svg = (body, bg) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="100%" height="100%">${bg ? `<rect width="512" height="512" fill="${bg}"/>` : ''}${body}</svg>`;
const shots = [
  // App Store and Play icons must be square and opaque; the stores round the corners themselves.
  ['icon-only.png', 1024, svg(flake(1), BLUE)],
  // Android adaptive icon: the phone crops the outer third, so the snowflake sits small in the middle.
  ['icon-foreground.png', 1024, svg(flake(0.62))],
  ['icon-background.png', 1024, svg('', BLUE)],
  ['splash.png', 2732, svg(flake(0.22), NAVY)],
  ['splash-dark.png', 2732, svg(flake(0.22), NAVY)],
];
const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const [name, size, markup] of shots) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0;background:transparent">${markup}</body></html>`);
  await page.screenshot({ path: root + 'assets/' + name, omitBackground: true });
  console.log('assets/' + name);
}
await browser.close();
