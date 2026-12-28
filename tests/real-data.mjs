// 接着 five.mjs 做出的真实记账工具，验数据：刷新、重启、关掉重开、换浏览器、两个标签页、下载。
// 用法：node tests/real-data.mjs <five 的输出目录> <重启服务的命令>
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, liveFrame } from './browser.mjs';
import { checker } from './server.mjs';

const [out, restart] = process.argv.slice(2);
const { url, cookies } = JSON.parse(readFileSync(`${out}/session.json`, 'utf8'));
const { browser, stop } = await launch();
const { check, finish } = checker();
process.on('exit', stop);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const enter = async (mine = true) => {
  const context = await browser.createBrowserContext();
  if (mine) await context.setCookie(...cookies);
  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'networkidle0' });
  return page;
};
/** 不管模型把页面写成什么样：填第一个金额框，点那张表单的提交按钮。 */
const record = async (frame, money) => {
  await frame.$eval('input[type=number], input[inputmode=decimal]', (i, v) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, v);
    i.dispatchEvent(new Event('input', { bubbles: true }));
    i.dispatchEvent(new Event('change', { bubbles: true }));
    (i.form?.querySelector('[type=submit], button:not([type])') ?? [...document.querySelectorAll('button')].find((b) => /保存|添加|记一笔/.test(b.innerText))).click();
  }, money);
  await wait(900);
};
const shows = async (frame, money) => (await frame.evaluate(() => document.body.innerText)).includes(money);
const has = async (page, money) => shows(await liveFrame(page), money);

let page = await enter();
await check('记一笔，页面上能看到', async () => {
  await record(await liveFrame(page), '25.5');
  assert.ok(await has(page, '25.5'));
  await page.screenshot({ path: `${out}/6-记了一笔.png` });
});
await check('刷新后还在', async () => { await page.reload({ waitUntil: 'networkidle0' }); assert.ok(await has(page, '25.5')); });
await check('重启服务后还在', async () => {
  execSync(restart, { stdio: 'ignore', shell: '/bin/zsh' });
  await wait(3000);
  await page.reload({ waitUntil: 'networkidle0' });
  assert.ok(await has(page, '25.5'));
});
await check('关掉重开还在', async () => { await page.browserContext().close(); page = await enter(); assert.ok(await has(page, '25.5')); });
await check('换浏览器读不到', async () => {
  const other = await enter(false);
  assert.match(await other.evaluate(() => document.body.innerText), /找不到这个项目/);
});
await check('两个标签页同时改：后改的那个提示并换成最新，两笔最后都在', async () => {
  const second = await page.browserContext().newPage();
  await second.evaluateOnNewDocument(() => {
    Object.defineProperty(document, 'visibilityState', { get: () => 'visible' });
    document.addEventListener('visibilitychange', (e) => e.stopImmediatePropagation(), true);
  });
  await second.goto(url, { waitUntil: 'networkidle0' });
  await record(await liveFrame(page), '11.11');
  await record(await liveFrame(second), '22.22');
  assert.ok(await second.$('.data-state'), '应有提示');
  assert.deepEqual([await has(second, '11.11'), await has(second, '22.22')], [true, false]);
  await record(await liveFrame(second), '22.22');
  await page.reload({ waitUntil: 'networkidle0' });
  assert.deepEqual([await has(page, '25.5'), await has(page, '11.11'), await has(page, '22.22')], [true, true, true]);
});
await check('下载的文件双击能用，数据能存', async () => {
  const dir = mkdtempSync(join(process.env.PROFILE_ROOT || tmpdir(), 'shunshou-download-'));
  const session = await page.createCDPSession();
  await session.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir, browserContextId: page.browserContext().id });
  await page.evaluate(() => [...document.querySelectorAll('.tools button')].find((b) => b.innerText === '下载').click());
  for (let i = 0; i < 50 && !readdirSync(dir).some((f) => f.endsWith('.html')); i++) await wait(100);
  const [file] = readdirSync(dir);
  console.log('  文件名', file);
  assert.doesNotMatch(readFileSync(join(dir, file), 'utf8'), /shunshou|Content-Security-Policy/);
  const alone = await page.browserContext().newPage();
  await alone.goto(`file://${encodeURI(join(dir, file))}`);
  await record(alone.mainFrame(), '33.3');
  await alone.reload();
  assert.ok(await shows(alone.mainFrame(), '33.3'));
});
finish();
