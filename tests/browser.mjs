// 无头浏览器的公用部分：独立临时资料目录，不碰用户的浏览器。
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';

/** 自己启动再连上去：puppeteer 默认会关掉隔离框独立进程，那样测出来的和用户的浏览器不一样。 */
export async function launch() {
  const userDataDir = mkdtempSync(join(process.env.PROFILE_ROOT || tmpdir(), 'shunshou-chrome-'));
  console.log('临时浏览器目录', userDataDir);
  const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
    '--headless=new',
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
  const browser = await puppeteer.connect({ browserWSEndpoint, defaultViewport: { width: 1360, height: 860 } });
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
export async function edit(page, prompt) {
  await page.waitForFunction(() => !document.querySelector('.composer button[type=submit]').innerText.includes('正在'));
  await page.type('.composer textarea', prompt);
  await page.click('.composer button[type=submit]');
}
/** 等第 n 次任务有结果，返回最后一张卡片的内容。 */
export async function settle(page, n, timeout = 60_000) {
  await page.waitForFunction((count) => {
    const cards = document.querySelectorAll('.run');
    return cards.length === count && cards[count - 1].querySelector('.result, .failure');
  }, { timeout, polling: 100 }, n);
  return page.$$eval('.run', (els) => els.at(-1).innerText);
}
export async function liveFrame(page) {
  const el = await page.waitForSelector('iframe[data-role=live]', { timeout: 10_000 });
  const frame = await el.contentFrame();
  await frame.waitForSelector('body *', { timeout: 10_000 });
  return frame;
}
