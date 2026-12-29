// 用假模型走一遍真实界面：成功、失败、换备用、隔离、刷新。先 npm run build。
// VIEW=phone 时用手机宽度走同一遍。第一个参数只跑名字里带这几个字的。
import assert from 'node:assert/strict';
import { workbench } from './workbench.mjs';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { edit, launch, liveFrame, PHONE, pickMode, see, settle, startFromHome, text } from './browser.mjs';
import { startApp, startMock, tempData } from './server.mjs';

// 这里所有场景同时跑、又都来自同一个地址，先把次数上限放大。上限本身在 e2e-limits.mjs 里测。
const loose = Object.fromEntries(['LIMIT_PER_IP', 'LIMIT_SITE', 'LIMIT_DEEPSEEK', 'PARALLEL_SITE', 'LIMIT_MSG_PER_IP', 'LIMIT_MSG_SITE'].map((k) => [k, '1000']));
const mock = startMock(PHONE ? 4394 : 4399);
const { calls } = mock;
const shot = (page, name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${PHONE ? '手机' : '电脑'}-${name}.png` });
const [app, tight] = await Promise.all([
  startApp(PHONE ? 4317 : 4311, mock.url, { DATA_DIR: tempData(), ...loose }),
  // 每人只能做 1 次，用来看次数用完后的样子。
  startApp(PHONE ? 4318 : 4312, mock.url, { DATA_DIR: tempData(), LIMIT_PER_VISITOR: '1' }),
]);
const { base } = app;

const { browser, stop } = await launch();
const results = [];
const only = process.argv[2];
const within = (work, ms, message) => Promise.race([work, new Promise((_, no) => setTimeout(() => no(new Error(message)), ms))]);
const log = (state, name, ms, why = '') => {
  results.push(state);
  console.log(state, name, `${(ms / 1000).toFixed(1)}s`, why);
};
// 同时最多跑 6 个场景。全部一起开会把电脑占满，试运行就会因为太慢被误判成卡死。
const waiting = [];
let free = 6;
const slot = () => new Promise((go) => { if (free > 0) { free--; go(); } else waiting.push(go); });
const release = () => { const next = waiting.shift(); if (next) next(); else free++; };
async function scene(name, work) {
  if (only && !name.includes(only)) return;
  await slot();
  try { await play(name, work); } finally { release(); }
}
async function play(name, work) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const began = Date.now();
  try {
    await within(work(page, context), 55_000, '这个场景 55 秒没跑完');
    assert.deepEqual(errors, [], '主页面有报错');
    log('通过', name, Date.now() - began);
  } catch (error) {
    log('没过', name, Date.now() - began, String(error.message).slice(0, 400));
  }
  await within(context.close(), 3000, '').catch(() => {});
}
const checkModes = async (page) => {
  assert.deepEqual(await page.$$eval('.modes label', (els) => els.map((e) => e.dataset.time)), ['20 到 40 秒', '约 1 分钟', '2 到 5 分钟']);
  assert.deepEqual(await page.$$eval('.modes label', (els) => els.map((e) => e.textContent)), ['极速', '标准', '深度思考']);
  assert.equal(await page.$eval('.modes input:checked', (i) => i.parentElement.textContent), '标准', '默认仍是标准');
};
/** 写代码时会自动切到代码，点回预览看。 */
const openPreview = async (page) => {
  await page.evaluate(() => [...document.querySelectorAll('.tab')].find((b) => b.innerText === '预览').click());
  await new Promise((r) => setTimeout(r, 200));
};
const make = (s) => `做一个计数器 场景:${s}`;
/** 先做好一个能用的版本并点两下，再用某个场景改坏它，确认旧版本和数据都没动。 */
async function breakIt(page, s, reason, timeout) {
  await startFromHome(page, base, make('正常'));
  await settle(page, 1);
  let frame = await liveFrame(page);
  await frame.click('#add'); await frame.click('#add');
  assert.equal(await frame.$eval('#n', (e) => e.textContent), '2', '提交修改前两次点击都要生效');
  await edit(page, `改一下 场景:${s}`);
  const card = await settle(page, 2, timeout);
  assert.match(card, reason);
  assert.match(card, /右边还是版本 1/);
  // 遮在上面的提示刚撤掉，等画面更新后再点，人也不会比这更快。
  await new Promise((r) => setTimeout(r, s === '死循环' ? 1500 : 300));
  frame = await liveFrame(page);
  assert.equal(await frame.$eval('#n', (e) => e.textContent), '2');
  await frame.click('#add');
  assert.equal(await frame.$eval('#n', (e) => e.textContent), '3');
  assert.deepEqual(await text(page, '.version'), ['版本 1']);
}

await Promise.all([
  // 最慢的先开始。
  scene('第三版：全屏、手改试跑、版本恢复、访客隔离和撤销', (page) => workbench(page, browser, base, shot)),
  scene('失败不覆盖：两个模型都没回应', (page) => breakIt(page, '没回应', /15 秒没有开始输出/, 45_000)),
  scene('首页：点示例填入，空内容不能提交', async (page) => {
    await page.goto(base, { waitUntil: 'networkidle0' });
    const disabled = () => page.$eval('.composer button[type=submit]', (b) => b.disabled);
    assert.equal(await disabled(), true);
    await page.type('.composer textarea', '   ');
    assert.equal(await disabled(), true);
    assert.equal(await page.$('.home .tape'), null, '输入框左边不再有黄色图案');
    await shot(page, '首页');
    const cards = await page.$$('.example');
    assert.equal(cards.length, 3);
    await cards[1].click();
    assert.match(await page.$eval('.composer textarea', (t) => t.value), /生成一张日出的照片/);
    assert.equal(await disabled(), false);
    await checkModes(page);
    await pickMode(page, '深度思考');
    assert.match((await text(page, '.composer-note'))[0], /MiniMax M4.*2 到 5 分钟/);
  }),

  scene('主流程：清单、代码、预览、数据跟到新版本', async (page) => {
    await startFromHome(page, base, make('正常'));
    await page.waitForSelector('.code', { timeout: 15_000 });
    const card = await settle(page, 1);
    assert.deepEqual(await text(page, '.tab[aria-selected=true]'), ['预览']);
    assert.equal((await text(page, '.tools button')).filter((t) => t === '下载').length, 1);
    await see(page, '聊天');
    await page.click('.process summary');
    assert.match((await text(page, '.process'))[0], /MiniMax M3/);
    await page.click('.plan summary');
    assert.match((await text(page, '.plan'))[0], /刷新后数字还在/);
    await page.click('.process summary');
    await page.click('.plan summary');
    await see(page, '预览');
    assert.match(card, /多人同步/);
    assert.match(card, /\d+ 步，用时 [\d.]+ 秒，MiniMax M3[\s\S]*做好了一个计数器。[\s\S]*版本 1/);
    assert.equal((await text(page, 'button')).filter((t) => t === '下载').length, 1);
    await shot(page, '做好了');
    assert.equal(await page.$('.code'), null, '写完应自动切到预览');
    await checkModes(page);
    let frame = await liveFrame(page);
    await frame.click('#add'); await frame.click('#add');
    if (!PHONE) {
      await page.evaluate(() => [...document.querySelectorAll('.tools button')].find((b) => b.innerText === '手机宽度').click());
      assert.equal(await page.$eval('iframe[data-role=live]', (f) => f.clientWidth), 390);
      assert.equal(await frame.$eval('#n', (e) => e.textContent), '2', '切宽度不该重新加载');
    }
    await page.evaluate(() => [...document.querySelectorAll('.tools button')].find((b) => b.innerText === '重新加载').click());
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(await (await liveFrame(page)).$eval('#n', (e) => e.textContent), '2', '重新加载后数据还在');
    await edit(page, '改一下 场景:正常');
    await settle(page, 2);
    await see(page, '聊天');
    await page.click('.run:last-child .plan summary');
    assert.match((await text(page, '.run:last-child .plan'))[0], /这次新加的一条\s*有改动/);
    frame = await liveFrame(page);
    assert.equal(await frame.$eval('#n', (e) => e.textContent), '2', '新版本要带上原来的数据');
    await page.reload({ waitUntil: 'networkidle0' });
    assert.deepEqual(await text(page, '.version'), ['版本 2']);
    assert.equal((await page.$$('.run')).length, 2);
    assert.equal(await (await liveFrame(page)).$eval('#n', (e) => e.textContent), '2', '刷新整个网页后数据还在');
  }),

  scene('工作台：首段延迟、手动切页、接着改保留草稿', async (page) => {
    // 截图的耗时不能决定首段是否已到达。只暂停本页写代码请求，再原样放行。
    const session = await page.createCDPSession();
    const paused = new Promise(resolve => session.once('Fetch.requestPaused', resolve));
    await session.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/projects/*/code' }] });
    await startFromHome(page, base, make('慢'));
    const { requestId } = await paused;
    await page.waitForSelector('.steps');
    const selection = () => text(page, '.tab[aria-selected=true]');
    assert.deepEqual(await selection(), [PHONE ? '聊天' : '预览']);
    assert.doesNotMatch((await text(page, '.awaiting'))[0], /还没有小工具/);
    assert.equal(await page.$('.code'), null);
    await shot(page, '接收');
    await page.type('.composer textarea', '把按钮放大');
    assert.equal(await page.$eval('.composer button', (b) => b.disabled), true);
    await session.send('Fetch.continueRequest', { requestId });
    await session.send('Fetch.disable');
    await page.waitForSelector('.code');
    assert.deepEqual(await selection(), [PHONE ? '聊天' : '代码']);
    await see(page, '代码');
    assert.deepEqual(await selection(), ['代码']);
    await page.waitForFunction(() => document.querySelector('.code code')?.textContent.includes('<body>'));
    await shot(page, '写代码');
    await page.focus('.tab[aria-selected=true]');
    await page.keyboard.press('ArrowLeft');
    assert.deepEqual(await selection(), ['预览']);
    await page.waitForSelector('iframe[data-role=trial]');
    assert.deepEqual(await selection(), ['预览']);
    await settle(page, 1);
    await page.click(PHONE ? '.revise-bar' : '.tools .revise');
    await page.waitForFunction(() => document.activeElement === document.querySelector('.composer textarea'));
    assert.equal(await page.$eval('.composer textarea', (t) => t.value), '把按钮放大');
    await shot(page, '保留草稿');
  }),
  scene('失败不覆盖：代码截断', (page) => breakIt(page, '截断', /没有写完/)),
  scene('失败不覆盖：网页报错', (page) => breakIt(page, '报错', /missingFunction/)),
  scene('失败不覆盖：按钮没绑事件', (page) => breakIt(page, '没绑事件', /没有反应/)),
  scene('失败不覆盖：抢先谎报没问题，1.5 秒后报错', (page) => breakIt(page, '谎报', /sneakyFunction/)),
  scene('失败不覆盖：试运行时写的数据不算数', async (page) => {
    await breakIt(page, '乱写数据', /brokenFunction/);
    await page.reload({ waitUntil: 'networkidle0' });
    assert.equal(await (await liveFrame(page)).$eval('#n', (e) => e.textContent), '3');
  }),
  scene('失败不覆盖：引用外网', (page) => breakIt(page, '外链', /外部网址/)),
  scene('失败不覆盖：两个模型都断流', (page) => breakIt(page, '断流', /两个模型都没成功.*中途断开/)),
  scene('死循环：试运行时卡死，主页面还能用', async (page) => {
    await breakIt(page, '死循环', /没有反应|卡死/, 40_000);
  }),

  scene('重试：失败后点重试，不重做规划', async (page) => {
    await startFromHome(page, base, make('全挂'));
    assert.match(await settle(page, 1), /两个模型都没成功/);
    const count = (planning) => calls.filter((c) => c.scene === '全挂' && c.planning === planning).length;
    assert.deepEqual([count(true), count(false)], [1, 2]);
    await page.click('.failure .button');
    for (let i = 0; i < 50 && count(false) < 4; i++) await new Promise((r) => setTimeout(r, 100));
    await settle(page, 1);
    assert.deepEqual([count(true), count(false)], [1, 4], '重试只重做写代码');
  }),
  scene('换备用：限流时换 DeepSeek，并写明', async (page) => {
    await startFromHome(page, base, make('限流'));
    const card = await settle(page, 1);
    assert.match(card, /MiniMax M3 没做成（请求太多，被限流），已换 DeepSeek Flash/);
    assert.match(card, /做好了一个计数器。[\s\S]*版本 1/);
  }),
  scene('换备用：余额不足也能认出来', async (page) => {
    await startFromHome(page, base, make('余额'));
    assert.match(await settle(page, 1), /余额不足），已换 DeepSeek Flash/);
  }),
  scene('深度思考：显示正在思考', async (page) => {
    await startFromHome(page, base, make('正常'), '深度思考');
    await page.waitForFunction(() => /正在思考 \d+ 秒/.test(document.querySelector('.steps')?.innerText ?? ''), { timeout: 10_000 });
    await settle(page, 1);
    await see(page, '聊天');
    await page.click('.process summary');
    assert.match((await text(page, '.process'))[0], /MiniMax M4/);
  }),

  scene('隔离：读不到主页面，联不了网', async (page) => {
    await startFromHome(page, base, make('偷看'));
    await settle(page, 1);
    const out = JSON.parse(await (await liveFrame(page)).$eval('#out', (e) => e.textContent));
    console.log('隔离结果', JSON.stringify(out));
    for (const [name, value] of Object.entries(out)) assert.match(value, /^被拦/, name);
    assert.ok(page.url().startsWith(base));
  }),
  scene('隔离：小工具不能把自己换成别的网站', async (page, context) => {
    const outside = [];
    page.on('request', (r) => { if (r.url().includes('example.com')) outside.push(r.url()); });
    page.on('requestfailed', (r) => { if (r.url().includes('example.com')) outside.pop(); });
    await startFromHome(page, base, make('自己跳走'));
    await settle(page, 1);
    await (await liveFrame(page)).click('#go');
    await new Promise((r) => setTimeout(r, 1500));
    assert.deepEqual(outside, []);
    assert.ok(!page.frames().some((f) => f.url().includes('example.com')));
  }),
  scene('刷新：生成中刷新，显示中断并能重试', async (page) => {
    await startFromHome(page, base, make('慢'));
    await page.waitForSelector('.code', { timeout: 15_000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    assert.match(await settle(page, 1, 10_000), /被中断/);
    assert.ok(await page.$('.failure .button'));
  }),
  scene('自动修复：报错后界面提示“报错了，正在自动修”，修好后做出版本 1', async (page) => {
    await startFromHome(page, base, make('修好'));
    await page.waitForFunction(() => document.querySelector('.steps')?.innerText.includes('报错了，正在自动修'), { timeout: 20_000 });
    const card = await settle(page, 1);
    assert.match(card, /做好了一个计数器。[\s\S]*版本 1/);
    const frame = await liveFrame(page);
    await frame.click('#add');
    assert.equal(await frame.$eval('#n', (e) => e.textContent), '1');
  }),
  scene('自动修复：修的时候刷新，显示中断并能重试', async (page) => {
    await startFromHome(page, base, make('修的时候慢'));
    await page.waitForFunction(() => document.querySelector('.steps')?.innerText.includes('报错了，正在自动修'), { timeout: 20_000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    assert.match(await settle(page, 1, 15_000), /被中断/);
    await page.click('.failure .button');
    await page.waitForFunction(() => !document.querySelector('.failure'), { timeout: 10_000 });
    assert.match(await settle(page, 1), /做好了一个计数器。[\s\S]*版本 1/);
  }),
  scene('并发：另一个窗口在做时不能再提要求', async (page, context) => {
    await startFromHome(page, base, make('慢'));
    await page.waitForSelector('.code', { timeout: 15_000 });
    const other = await context.newPage();
    await other.goto(page.url(), { waitUntil: 'domcontentloaded' });
    await other.waitForFunction(() => document.querySelector('.composer button[type=submit]')?.innerText.includes('另一处'));
    const id = new URL(page.url()).pathname.split('/').pop();
    const status = await other.evaluate(async (pid) => (await fetch(`/api/projects/${pid}/plan`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ runId: crypto.randomUUID(), prompt: '插队' }),
    })).status, id);
    assert.equal(status, 409);
    await settle(page, 1);
    await other.waitForFunction(() => document.querySelector('.result'), { timeout: 10_000 });
  }),
  scene('访客：换一个浏览器打不开别人的项目', async (page) => {
    await startFromHome(page, base, make('正常'));
    await settle(page, 1);
    await see(page, '聊天');
    assert.match((await text(page, '.composer-note'))[0], /今天还能做 19 次/);
    assert.equal(await page.evaluate(() => document.cookie), '', '网页脚本读不到编号');
    const other = await (await browser.createBrowserContext()).newPage();
    await other.goto(page.url(), { waitUntil: 'networkidle0' });
    assert.match(await other.evaluate(() => document.body.innerText), /找不到这个项目/);
    assert.equal(await other.$('iframe'), null);
  }),
  scene('闲聊：首页讲笑话，只回答，不出版本；建议只填进输入框', async (page) => {
    await startFromHome(page, base, '讲个笑话 场景:闲聊');
    const card = await settle(page, 1);
    assert.match(card, /小明问：<b>为什么<\/b>？\n因为所以。/, '当普通文字显示');
    assert.equal(await page.$('.steps'), null);
    assert.equal(await page.$('iframe'), null);
    assert.deepEqual(await text(page, '.version'), []);
    await see(page, '预览');
    assert.match((await text(page, '.empty'))[0], /还没有小工具，说一句想做什么就开始/);
    await see(page, '聊天');
    await shot(page, '回答');
    await page.click('.picks button');
    assert.equal(await page.$eval('.composer textarea', (t) => t.value), '做个讲笑话的小工具');
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(!calls.some((c) => c.user.includes('做个讲笑话的小工具')), '点建议不会自己发出去');
    await page.$eval('.composer textarea', (t) => t.select());
    await edit(page, '再讲一个 场景:闲聊');
    await settle(page, 2);
    const again = calls.find((c) => c.user.endsWith('再讲一个 场景:闲聊'));
    assert.match(again.user, /【之前的对话】\n用户：讲个笑话 场景:闲聊\n你：小明问/, '带上了上一条的回答');
    await page.reload({ waitUntil: 'networkidle0' });
    assert.equal((await page.$$('.reply')).length, 2);
    await edit(page, '做一个计数器 场景:正常');
    assert.match(await settle(page, 3), /做好了一个计数器。[\s\S]*版本 1/);
  }),
  scene('反问：给选项，回答后带着原话去做；连着问会换备用', async (page) => {
    await startFromHome(page, base, '我想记账 场景:反问');
    assert.match(await settle(page, 1), /主要记哪一类？[\s\S]*日常开支[\s\S]*生意进出/);
    await shot(page, '反问');
    await page.reload({ waitUntil: 'networkidle0' });
    await page.click('.picks button');
    assert.equal(await page.$eval('.composer textarea', (t) => t.value), '日常开支');
    await edit(page, ' 场景:连问');
    const card = await settle(page, 2);
    assert.match(card, /MiniMax M3 没做成（刚问过又接着问），已换 DeepSeek Flash/);
    assert.match(card, /做好了一个计数器。[\s\S]*版本 1/);
    const mine = calls.filter((c) => c.scene === '连问');
    for (const call of mine) assert.match(call.user, /【最初的要求】\n我想记账 场景:反问[\s\S]*主要记哪一类？[\s\S]*日常开支 场景:连问/);
    assert.deepEqual(mine.map((c) => [c.planning, c.model]), [[true, 'MiniMax-M3'], [true, 'deepseek-flash'], [false, 'MiniMax-M3']]);
  }),
  scene('判断：缺种类换备用；又问又做，先答再做；做好后提问不改版本', async (page) => {
    await startFromHome(page, base, make('缺种类'));
    assert.match(await settle(page, 1), /没有说明要回答还是要做），已换 DeepSeek Flash[\s\S]*做好了一个计数器。[\s\S]*版本 1/);
    await edit(page, '能改颜色吗，顺便改一下 场景:边答边做');
    assert.match(await settle(page, 2), /先回答你：可以。[\s\S]*做好了一个计数器。[\s\S]*版本 2/);
    const frame = await liveFrame(page);
    await frame.click('#add');
    await edit(page, '数据存在哪 场景:闲聊');
    await settle(page, 3);
    assert.match(calls.find((c) => c.user.endsWith('数据存在哪 场景:闲聊')).user, /【当前代码】/);
    assert.deepEqual(await text(page, '.version'), ['版本 2']);
    assert.equal(await (await liveFrame(page)).$eval('#n', (e) => e.textContent), '1', '提问不动右边');
  }),
  scene('下载：一个文件，双击能用，数据能存，没有隔离代码', async (page) => {
    await startFromHome(page, base, make('正常'));
    await settle(page, 1);
    const dir = mkdtempSync(join(process.env.PROFILE_ROOT || tmpdir(), 'shunshou-download-'));
    const session = await page.createCDPSession();
    await session.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir, browserContextId: page.browserContext().id });
    await page.evaluate(() => [...document.querySelectorAll('.tools button')].find((b) => b.innerText === '下载').click());
    for (let i = 0; i < 50 && !readdirSync(dir).includes('计数器.html'); i++) await new Promise((r) => setTimeout(r, 100));
    const file = join(dir, '计数器.html');
    assert.doesNotMatch(readFileSync(file, 'utf8'), /shunshou|Content-Security-Policy/);
    const alone = await page.browserContext().newPage();
    await alone.goto(`file://${file}`);
    await alone.click('#add'); await alone.click('#add');
    await alone.reload();
    assert.equal(await alone.$eval('#n', (e) => e.textContent), '2');
    assert.ok((await text(page, '.tools button')).includes('下载'));
  }),
  scene('多文件带图片：试运行、预览、修改、刷新都有图；下载成一个文件，断网也能看', async (page) => {
    await startFromHome(page, base, make('图文'));
    assert.match(await settle(page, 1), /做好了，背景是刚画的日出。/);
    const check = async (frame) => {
      await frame.waitForFunction(() => document.querySelector('#pic')?.naturalWidth > 0, { timeout: 5000 });
      assert.match(await frame.$eval('body', (b) => getComputedStyle(b).backgroundImage), /^url\("data:image\/jpeg;base64,/);
    };
    let frame = await liveFrame(page);
    await check(frame);
    await frame.click('#add');
    await edit(page, '按钮大一点 场景:图文');
    assert.match(await settle(page, 2), /按钮放大了。/);
    await page.reload({ waitUntil: 'networkidle0' });
    frame = await liveFrame(page);
    await check(frame);
    assert.deepEqual(await frame.$eval('#add', (b) => getComputedStyle(b).fontSize), '20px');
    assert.equal(await frame.$eval('#n', (e) => e.textContent), '1');
    const dir = mkdtempSync(join(process.env.PROFILE_ROOT || tmpdir(), 'shunshou-download-'));
    const session = await page.createCDPSession();
    await session.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir, browserContextId: page.browserContext().id });
    await page.evaluate(() => [...document.querySelectorAll('.tools button')].find((b) => b.innerText === '下载').click());
    for (let i = 0; i < 50 && !readdirSync(dir).includes('计数器.html'); i++) await new Promise((r) => setTimeout(r, 100));
    const alone = await page.browserContext().newPage();
    await alone.setOfflineMode(true);
    await alone.goto(`file://${join(dir, '计数器.html')}`);
    await check(alone);
    await alone.click('#add');
    assert.equal(await alone.$eval('#n', (e) => e.textContent), '1');
  }),
  scene('制作过程：每一步都是真实动作，带文件名、增减行数和用时，刷新后一样', async (page) => {
    await startFromHome(page, base, make('图文'));
    await settle(page, 1);
    await see(page, '聊天');
    const rows = () => page.$$eval('.thread li', (els) => els.map((e) => e.innerText.replace(/\s+/g, ' ')));
    const before = await rows();
    const want = [/^想好要做什么 [\d.]+ 秒/, /^生成图片 assets\/sunrise\.jpg/, /^写了 index\.html ?\+11/, /^写了 styles\/main\.css ?\+3/, /^写了 scripts\/store\.js ?\+4/, /^写了 scripts\/app\.js ?\+4/, /^检查文件和语法，通过/, /^试运行，没有报错 3\.\d 秒/];
    assert.equal(before.length, want.length, before.join('|'));
    want.forEach((re, i) => assert.match(before[i], re));
    assert.ok(await page.$eval('.process', (d) => d.open), '默认展开');
    await page.waitForFunction(() => document.querySelector('.thread img')?.naturalWidth > 0);
    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForSelector('.thread li');
    assert.deepEqual(await rows(), before);
  }),
  scene('代码文件夹：正在写哪个就跟到哪个；每个文件都能看、能改，改一个存成新版本', async (page) => {
    await startFromHome(page, base, make('工具慢'));
    await page.waitForSelector('.thread [data-kind=write]', { timeout: 15_000 });
    await see(page, '代码');
    await page.waitForFunction(() => document.querySelector('.tree .file[aria-current]')?.title === 'styles/main.css', { timeout: 20_000, polling: 50 });
    await page.waitForFunction(() => document.querySelector('.tree .file[aria-current]')?.title === 'scripts/app.js', { timeout: 20_000, polling: 50 });
    await settle(page, 1);
    await see(page, '代码');
    if (!PHONE) await page.click('.tab[aria-controls=code]');
    const open = async (name, inside = '.source') => {
      const box = inside === '.source' ? '.project' : '.draft-area';
      if (PHONE) await page.click(`${box} .pick-file`);
      await page.evaluate((b, n) => [...document.querySelectorAll(`${b} .tree .file`)].find((f) => f.title === n).click(), box, name);
    };
    assert.deepEqual(await page.$$eval('.tree .folder', (els) => els.map((e) => e.textContent)), ['styles', 'scripts']);
    await open('styles/main.css');
    assert.match((await text(page, '.code code'))[0] ?? await page.$eval('.code code', (c) => c.textContent), /^body \{ font-family/);
    await shot(page, '代码文件夹');
    await page.click('.edit-source');
    await page.waitForSelector('.draft-area textarea');
    assert.match(await page.$eval('.draft-area textarea', (t) => t.value), /^body/, '从正在看的文件开始改');
    const write = (from, to) => page.$eval('.draft-area textarea', (el, a, b) => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, el.value.replace(a, b));
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, from, to);
    await write('color: black', 'color: rgb(1, 2, 3)');
    await open('scripts/app.js', '.draft-area');
    await write('n++', 'n += 5');
    await open('styles/main.css', '.draft-area');
    assert.match(await page.$eval('.draft-area textarea', (t) => t.value), /rgb\(1, 2, 3\)/, '换文件不丢草稿');
    await page.click('.try');
    await page.waitForSelector('.draft-area .sample', { timeout: 12_000 });
    await page.click('.commit');
    await page.waitForFunction(() => document.querySelector('.version').textContent === '版本 2', { timeout: 8000 });
    const frame = await liveFrame(page);
    await frame.click('#add');
    assert.deepEqual(await frame.evaluate(() => [document.querySelector('#n').textContent, getComputedStyle(document.querySelector('#add')).color]), ['5', 'rgb(1, 2, 3)']);
    const id = new URL(page.url()).pathname.split('/').pop();
    const files = await page.evaluate(async (p) => (await (await fetch(`/api/projects/${p}`)).json()).files.text, id);
    assert.deepEqual(Object.keys(files), ['index.html', 'scripts/app.js', 'scripts/store.js', 'styles/main.css']);
  }),
  scene('只要图片：右边直接看图、能下载，刷新后还在；能分享，撤销后打不开', async (page) => {
    await startFromHome(page, base, '生成一张日出的照片 场景:画图');
    assert.match(await settle(page, 1), /画好了。海边日出/);
    const see1 = async (p) => { await p.waitForFunction(() => document.querySelector('.pictures img')?.naturalWidth === 320, { timeout: 8000 }); };
    await see(page, '预览');
    await see1(page);
    assert.match((await text(page, '.pictures figcaption'))[0], /sunrise\.jpg[\s\S]*320 × 181[\s\S]*下载图片/);
    await shot(page, '看图');
    await page.reload({ waitUntil: 'networkidle0' });
    await see(page, '预览');
    await see1(page);
    const dir = mkdtempSync(join(process.env.PROFILE_ROOT || tmpdir(), 'shunshou-download-'));
    const session = await page.createCDPSession();
    await session.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir, browserContextId: page.browserContext().id });
    await page.click('.pictures .button');
    for (let i = 0; i < 50 && !readdirSync(dir).includes('sunrise.jpg'); i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(readFileSync(join(dir, 'sunrise.jpg')).subarray(0, 3).toString('hex'), 'ffd8ff');
    await page.click('.share-open');
    await page.waitForSelector('.share-action');
    await page.click('.share-action');
    await page.waitForSelector('.link-box input');
    const link = await page.$eval('.link-box input', (el) => el.value);
    const guest = await (await browser.createBrowserContext()).newPage();
    await guest.goto(link, { waitUntil: 'networkidle0' });
    await see1(guest);
    await page.click('.revoke');
    await page.click('.share-action');
    await page.waitForSelector('.link-box', { hidden: true });
    await guest.reload({ waitUntil: 'networkidle0' });
    assert.equal(await guest.$('.pictures'), null);
    await page.click('.close-panel');
    // 接着用它做网页，再把只有图片的版本恢复回来。
    await edit(page, '用它做个网页 场景:图文');
    await settle(page, 2);
    await page.click('.version');
    await page.waitForSelector('.past nav button:nth-child(2)');
    await page.click('.past nav button:nth-child(2)');
    await page.waitForSelector('.past .pictures img');
    await page.click('.restore');
    await page.waitForFunction(() => document.querySelector('.version').textContent === '版本 3', { timeout: 8000 });
    await see(page, '预览');
    await see1(page);
    // 接着做网页时，图还摆着，上面要写明这是旧的。
    await edit(page, '用这张图做个网页 场景:慢');
    await page.waitForSelector('.stale', { timeout: 15_000 });
    await openPreview(page);
    assert.match((await text(page, '.stale'))[0], /正在做新版.*还是版本 3/);
    const [note, album] = await page.evaluate(() => ['.stale', '.album'].map((s) => document.querySelector(s).getBoundingClientRect()).map((r) => ({ top: r.top, bottom: r.bottom, height: r.height })));
    assert.ok(note.height > 20 && note.bottom <= album.top + 1, '提示不能被图盖住');
    await shot(page, '看图时做新版');
    await settle(page, 3);
    assert.equal(await page.$('.stale'), null);
  }),
  scene('接着改：预览写明还是旧版；新建先问一句，回首页直接能写', async (page) => {
    await startFromHome(page, base, make('正常'));
    await settle(page, 1);
    assert.equal(await page.$('.stale'), null);
    await edit(page, '改一下 场景:慢');
    await page.waitForSelector('.stale', { timeout: 15_000 });
    await openPreview(page);
    assert.match((await text(page, '.stale'))[0], /正在做新版，做好会自动换上。现在看到的还是版本 1/);
    await shot(page, '做新版时的预览');
    const asked = [];
    page.on('dialog', (d) => { asked.push(d.message()); void d.dismiss(); });
    const { pathname } = new URL(page.url());
    await page.click('.new');
    await new Promise((r) => setTimeout(r, 300));
    assert.match(asked[0] ?? '', /还没做完.*仍然新建吗/);
    assert.equal(new URL(page.url()).pathname, pathname, '取消后留在原页');
    await settle(page, 2);
    assert.equal(await page.$('.stale'), null, '做好后提示消失');
    assert.deepEqual(await text(page, '.version'), ['版本 2']);
    // 在这个项目里换过模式，新建时仍从默认的标准开始。
    await see(page, '聊天');
    await pickMode(page, '深度思考');
    await page.click('.new');
    await page.waitForFunction(() => location.pathname === '/' && document.activeElement === document.querySelector('.composer textarea'), { timeout: 10_000 });
    assert.equal(asked.length, 1, '没在做时不用问');
    await page.waitForSelector('.projects li');
    assert.match((await text(page, '.projects li'))[0], /版本 2/, '原来的项目还在');
    await checkModes(page);
    for (const [name, model] of [['极速', /DeepSeek Flash/], ['深度思考', /MiniMax M4/], ['标准', /MiniMax M3/]]) {
      await pickMode(page, name);
      await page.waitForFunction((n) => document.querySelector('.modes input:checked').parentElement.textContent === n, { timeout: 3000 }, name);
      assert.match((await text(page, '.composer-note'))[0], model);
    }
  }),
  scene('生图没成：说清原因，不自动重发，上一版还能用', async (page) => {
    await startFromHome(page, base, make('正常'));
    await settle(page, 1);
    await edit(page, '画一张 场景:画不成');
    assert.match(await settle(page, 2), /没画成 assets\/sunrise\.jpg[\s\S]*内容安全检查[\s\S]*右边还是版本 1/);
    const frame = await liveFrame(page);
    await frame.click('#add');
    assert.equal(await frame.$eval('#n', (e) => e.textContent), '1');
  }),
  scene('联网：先搜再答，列出来源和查询日期', async (page) => {
    await startFromHome(page, base, '今天青岛几点日出 场景:查一下');
    const card = await settle(page, 1);
    assert.match(card, /搜了“青岛 日出时间”[\s\S]*07:08 日出[\s\S]*来源（\d+年\d+月\d+日查）/);
    assert.deepEqual(await page.$$eval('.sources a', (els) => els.map((a) => [a.href, a.rel])), [['https://example.com/qingdao', 'noopener noreferrer nofollow']]);
    assert.equal(calls.filter((c) => c.url === '/v1/tools/search').every((c) => c.user === '青岛 日出时间'), true);
  }),
  scene('输入框：快到上限时说还能写几个字；做的时候说明模式从下一句开始', async (page) => {
    await startFromHome(page, base, make('慢'));
    await page.waitForFunction(() => /模式从下一句开始用/.test(document.querySelector('.composer-note').innerText));
    await page.$eval('.composer textarea', (el) => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, '字'.repeat(480));
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.waitForFunction(() => /还能写 20 个字/.test(document.querySelector('.composer-note').innerText));
  }),
  scene('工具循环：检查没过会自己改好；试运行报错只改坏的那个文件', async (page) => {
    await startFromHome(page, base, make('先错后对'));
    assert.match(await settle(page, 1), /做好了一个计数器。/);
    await edit(page, '再做一次 场景:修文件');
    assert.match(await settle(page, 2), /版本 2/);
    const frame = await liveFrame(page);
    await frame.click('#add');
    assert.equal(await frame.$eval('#n', (e) => e.textContent), '1');
  }),
  scene('两个标签页：旧的盖不掉新的，切回来自动换成最新的', async (page, context) => {
    // 真实的切换由下面自己发，免得无头浏览器自己切来切去。
    const steady = () => {
      Object.defineProperty(document, 'visibilityState', { get: () => window.__hidden ? 'hidden' : 'visible' });
      document.addEventListener('visibilitychange', (e) => { if (e.isTrusted) e.stopImmediatePropagation(); }, true);
    };
    const show = (p, hidden) => p.evaluate((h) => { window.__hidden = h; document.dispatchEvent(new Event('visibilitychange')); }, hidden);
    await page.evaluateOnNewDocument(steady);
    await startFromHome(page, base, make('正常'));
    await settle(page, 1);
    const other = await context.newPage();
    await other.evaluateOnNewDocument(steady);
    await other.goto(page.url(), { waitUntil: 'networkidle0' });
    const count = async (p) => (await liveFrame(p)).$eval('#n', (e) => e.textContent);
    const pause = () => new Promise((r) => setTimeout(r, 700));
    const click = async (p) => { await (await liveFrame(p)).$eval('#add', (b) => b.click()); await pause(); };
    await click(page); await click(page);
    // 两个窗口并排都看得见，乙这一下是拿着旧数据改的。
    await click(other);
    assert.match((await text(other, '.data-state'))[0], /别的标签页里改过/);
    assert.equal(await count(other), '2', '乙换成了甲的数据');
    await click(other);
    assert.equal(await count(other), '3');
    await show(page, false);
    await pause();
    assert.equal(await count(page), '3', '切回甲时换成最新的');
    assert.deepEqual(await text(page, '.data-state'), [], '没有丢东西就不提示');
    // 甲藏在后面时乙接着改，甲这时候自己写数据也不会盖掉乙的。
    await show(page, true);
    await click(other);
    await click(page);
    assert.equal(await page.evaluate(async () => (await (await fetch(`/api${location.pathname.replace('/p/', '/projects/')}/data`)).json()).data.n), '4');
    await show(page, false);
    await pause();
    assert.equal(await count(page), '4');
  }),
  scene('次数：制作用完后按钮写明，还能聊天，写着恢复时间', async (page) => {
    await startFromHome(page, tight.base, make('正常'));
    await settle(page, 1);
    await see(page, '聊天');
    await page.waitForFunction(() => document.querySelector('.composer button[type=submit]').textContent === '今天的制作次数用完了，还能聊天');
    assert.match((await text(page, '.composer-note'))[0], /制作次数明天 0 点（北京时间）恢复。今天还能发 59 条消息/);
    await shot(page, '制作次数用完');
    await edit(page, '讲个笑话 场景:闲聊');
    assert.match(await settle(page, 2), /小明问/);
    await edit(page, '改一下 场景:正常');
    const card = await settle(page, 3);
    assert.match(card, /你今天的 1 次制作用完了/);
    assert.doesNotMatch(card, /重试/);
    assert.deepEqual(await text(page, '.version'), ['版本 1']);
  }),
  scene('首页：用这个做一点就开始，左上角回首页，最近的项目能打开、能删', async (page) => {
    await page.goto(base, { waitUntil: 'networkidle0' });
    await page.click('.use');
    await page.waitForFunction(() => location.pathname.startsWith('/p/'), { timeout: 15_000 });
    await settle(page, 1);
    await page.click('.logo');
    await page.waitForSelector('.projects li');
    assert.match((await text(page, '.projects li'))[0], /计数器[\s\S]*版本 1，今天/);
    await shot(page, '首页有项目');
    const drawn = await (await browser.createBrowserContext()).newPage();
    await drawn.goto(base, { waitUntil: 'networkidle0' });
    assert.equal(await drawn.$('.projects'), null, '第一次来的人看不到项目栏');
    await drawn.close();
    await page.click('.projects a');
    await page.waitForFunction(() => location.pathname.startsWith('/p/'));
    assert.equal(await (await liveFrame(page)).$eval('h1', (e) => e.textContent), '计数器');
    await page.goto(base, { waitUntil: 'networkidle0' });
    page.on('dialog', (d) => d.accept());
    await page.hover('.projects li');
    await page.click('.projects .drop');
    await page.waitForFunction(() => !document.querySelector('.projects'));
  }),
  scene('版面：不横向溢出；手机上预览下面有“接着改”', async (page) => {
    const wide = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    await page.goto(base, { waitUntil: 'networkidle0' });
    assert.ok(await wide() <= 0, '首页');
    await startFromHome(page, base, make('慢'));
    await page.waitForSelector('.spent', { timeout: 15_000 });
    assert.match((await text(page, '.spent'))[0], /已用 \d+ 秒，标准模式做一个约 1 分钟/);
    await shot(page, '生成中');
    await settle(page, 1);
    assert.ok(await wide() <= 0, '工作台');
    await shot(page, '接着改');
    if (PHONE) {
      for (const width of [390, 320]) {
        await page.setViewport({ width, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
        await new Promise((r) => setTimeout(r, 200));
        const sizes = await page.evaluate(() => ({
          stage: document.querySelector('.stage').clientWidth,
          right: Math.max(...[...document.querySelectorAll('.bar button, .top a, .revise-bar')].map((b) => b.getBoundingClientRect().right)),
        }));
        assert.equal(sizes.stage, width, '预览要占满屏幕宽度');
        assert.ok(sizes.right <= width, `按钮超出屏幕 ${width}：${sizes.right}`);
      }
    }
    const shown = await page.$eval('.revise-bar', (b) => { const r = b.getBoundingClientRect(); return r.height >= 44 && r.bottom <= innerHeight; });
    assert.equal(shown, PHONE);
    if (!PHONE) return;
    await page.click('.revise-bar');
    await page.waitForFunction(() => document.activeElement === document.querySelector('.composer textarea'));
    assert.equal(await page.$eval('.work', (w) => w.dataset.chat), 'true');
  }),
  scene('接口：别的来源和重复编号', async (page) => {
    const cookie = (await fetch(`${base}/api/me`)).headers.get('set-cookie').split(';')[0];
    const call = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', cookie, ...headers }, body: JSON.stringify(body) });
    assert.equal((await call('/api/projects', { prompt: 'x' }, { origin: 'https://evil.example' })).status, 403);
    assert.equal((await call('/api/projects', { prompt: 'x' }, { origin: 'null' })).status, 403);
    assert.equal((await call('/api/projects', { prompt: ' ' })).status, 400);
    assert.equal((await fetch(`${base}/api/projects/none`)).status, 404);
    const { id } = await (await call('/api/projects', { prompt: make('唯一编号') })).json();
    const { runs } = await (await fetch(`${base}/api/projects/${id}`, { headers: { cookie } })).json();
    await Promise.all([1, 2, 3].map(async () => (await call(`/api/projects/${id}/plan`, { runId: runs[0].id })).text()));
    assert.equal(calls.filter((c) => c.scene === '唯一编号').length, 1, '同一编号只能执行一次');
  }),
]);

// 单独跑：小工具用到一半卡死时，主页面会不会一起卡住。
await scene('死循环：点按钮后卡死，主页面反应时间', async (page) => {
  await startFromHome(page, base, make('点了死循环'));
  await settle(page, 1);
  const frame = await liveFrame(page);
  frame.click('#loop').catch(() => {});
  await new Promise((r) => setTimeout(r, 1000));
  const began = Date.now();
  await Promise.race([
    page.evaluate(() => [...document.querySelectorAll('.tab')].find((b) => b.innerText === '代码').click()),
    new Promise((_, no) => setTimeout(() => no(new Error('主页面 8 秒没有反应')), 8000)),
  ]);
  await page.waitForSelector('.code', { timeout: 5000 });
  console.log('卡死后主页面切标签用时', Date.now() - began, 'ms');
  await page.evaluate(() => [...document.querySelectorAll('.tab')].find((b) => b.innerText === '预览').click());
  await page.evaluate(() => [...document.querySelectorAll('.tools button')].find((b) => b.innerText === '重新加载').click());
  await new Promise((r) => setTimeout(r, 1500));
  const again = await Promise.race([
    liveFrame(page).then((f) => f.$eval('h1', (e) => e.textContent)),
    new Promise((r) => setTimeout(() => r('重新加载后仍打不开'), 6000)),
  ]);
  assert.equal(again, '点了才卡');
});

const bad = results.filter((r) => r !== '通过').length;
console.log(`共 ${results.length}，没过 ${bad}`);
stop();
await Promise.all([app.stop(), tight.stop()]); mock.stop();
process.exit(bad ? 1 : 0);
