// 无头浏览器的公用部分：独立临时资料目录，不碰用户的浏览器。
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';

/** 自己启动再连上去：puppeteer 默认会关掉隔离框独立进程，那样测出来的和用户的浏览器不一样。 */
export const PHONE = process.env.VIEW === 'phone';
const viewport = PHONE ? { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : { width: 1360, height: 860 };

export async function launch() {
  const userDataDir = mkdtempSync(join(process.env.PROFILE_ROOT || tmpdir(), 'shunshou-chrome-'));
  console.log('临时浏览器目录', userDataDir);
  const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
    '--headless=new',
    // 无头窗口与模拟手机使用相同比例，避免隔离框在独立进程里被二次缩放。
    ...(PHONE ? ['--force-device-scale-factor=2'] : []),
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=OptimizationGuideModelDownloading,OptimizationHints',
    '--disable-component-update',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    'about:blank',
  ]);
  const browserWSEndpoint = await new Promise((resolve, reject) => {
    let out = '';
    chrome.stderr.on('data', (d) => {
      out += d;
      const url = out.match(/DevTools listening on (ws:\S+)/)?.[1];
      if (url) resolve(url);
    });
    chrome.once('exit', () => reject(new Error('浏览器没有启动')));
  });
  const browser = await puppeteer.connect({ browserWSEndpoint, defaultViewport: viewport });
  return { browser, stop: () => chrome.kill('SIGKILL') };
}

export const text = (page, selector) => page.$$eval(selector, (els) => els.map((e) => e.innerText.trim()));

/** 从首页写需求、点“开始做”，走真实入口。 */
export async function startFromHome(page, base, prompt, mode) {
  await page.goto(base, { waitUntil: 'networkidle0' });
  if (mode) await pickMode(page, mode);
  await page.type('.composer textarea', prompt);
  await page.click('.composer button[type=submit]');
  await page.waitForFunction(() => location.pathname.startsWith('/p/'), { timeout: 15_000 });
}
export const pickMode = (page, name) => page.evaluate((n) => {
  [...document.querySelectorAll('.modes label')].find((l) => l.innerText.trim() === n).click();
}, name);
/** 手机上聊天和预览只能看见一个，点上面的标签切换。电脑上两边都在，不用切。 */
export async function see(page, name) {
  if (!PHONE) return;
  await page.evaluate((n) => [...document.querySelectorAll('.tab')].find((b) => b.innerText === n).click(), name);
  // 隔离框在另一个进程里，切换后要等画面更新，点击才会落到它上面。
  await new Promise((r) => setTimeout(r, 200));
}
export async function edit(page, prompt) {
  await page.waitForFunction(() => !document.querySelector('.composer button[type=submit]').textContent.includes('正在'));
  await see(page, '聊天');
  await page.type('.composer textarea', prompt);
  await page.click('.composer button[type=submit]');
}
/** 等第 n 次任务有结果，返回最后一张卡片的内容。 */
export async function settle(page, n, timeout = 60_000) {
  await page.waitForFunction((count) => {
    const cards = document.querySelectorAll('.run');
    const last = cards[count - 1];
    return cards.length === count && (last.querySelector('.result, .failure') || ['answer', 'ask'].includes(last.dataset.kind));
  }, { timeout, polling: 100 }, n);
  const open = await page.$eval('.work', (w) => w.dataset.chat);
  await see(page, '聊天');
  const card = await page.$$eval('.run', (els) => els.at(-1).innerText);
  if (open === 'false') await see(page, '预览');
  return card;
}
export async function liveFrame(page) {
  await see(page, '预览');
  const el = await page.waitForSelector('iframe[data-role=live]', { timeout: 10_000 });
  const frame = await el.contentFrame();
  await frame.waitForSelector('body *', { timeout: 10_000 });
  return frame;
}
