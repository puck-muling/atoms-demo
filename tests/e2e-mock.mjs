// 用假模型走一遍真实界面：成功、失败、换备用、隔离、刷新。先 npm run build。
import assert from 'node:assert/strict';
import { edit, launch, liveFrame, pickMode, settle, startFromHome, text } from './browser.mjs';
import { startApp, startMock, tempData } from './server.mjs';

// 这里所有场景同时跑、又都来自同一个地址，先把次数上限放大。上限本身在 e2e-limits.mjs 里测。
const loose = Object.fromEntries(['LIMIT_PER_IP', 'LIMIT_SITE', 'LIMIT_DEEPSEEK', 'PARALLEL_SITE'].map((k) => [k, '1000']));
const mock = startMock(4399);
const { calls } = mock;
const app = await startApp(4311, mock.url, { DATA_DIR: tempData(), ...loose });
const { base } = app;

const { browser, stop } = await launch();
const results = [];
const only = process.argv[2];
const within = (work, ms, message) => Promise.race([work, new Promise((_, no) => setTimeout(() => no(new Error(message)), ms))]);
const log = (state, name, ms, why = '') => {
  results.push(state);
  console.log(state, name, `${(ms / 1000).toFixed(1)}s`, why);
};
async function scene(name, work) {
  if (only && !name.includes(only)) return;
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
  assert.deepEqual(await text(page, '.modes label'), ['极速', '标准', '深度思考']);
  assert.equal(await page.$eval('.modes input:checked', (i) => i.parentElement.innerText.trim()), '标准', '默认仍是标准');
};
const make = (s) => `做一个计数器 场景:${s}`;
/** 先做好一个能用的版本并点两下，再用某个场景改坏它，确认旧版本和数据都没动。 */
async function breakIt(page, s, reason, timeout) {
  await startFromHome(page, base, make('正常'));
  await settle(page, 1);
  let frame = await liveFrame(page);
  await frame.click('#add'); await frame.click('#add');
  await edit(page, `改一下 场景:${s}`);
  const card = await settle(page, 2, timeout);
  assert.match(card, reason);
  assert.match(card, /右边还是版本 1/);
  if (s === '死循环') await new Promise((r) => setTimeout(r, 1500));
  frame = await liveFrame(page);
  assert.equal(await frame.$eval('#n', (e) => e.textContent), '2');
  await frame.click('#add');
  assert.equal(await frame.$eval('#n', (e) => e.textContent), '3');
  assert.deepEqual(await text(page, '.version'), ['版本 1']);
}

await Promise.all([
  scene('首页：点示例填入，空内容不能提交', async (page) => {
    await page.goto(base, { waitUntil: 'networkidle0' });
    const disabled = () => page.$eval('.composer button[type=submit]', (b) => b.disabled);
    assert.equal(await disabled(), true);
    await page.type('.composer textarea', '   ');
    assert.equal(await disabled(), true);
    const cards = await page.$$('.examples button');
    assert.equal(cards.length, 3);
    await cards[1].click();
    assert.match(await page.$eval('.composer textarea', (t) => t.value), /番茄钟/);
    assert.equal(await disabled(), false);
    await checkModes(page);
    await pickMode(page, '深度思考');
    assert.match((await text(page, '.composer-note'))[0], /MiniMax M4.*会先思考，大约需要 5 分钟/);
  }),

  scene('主流程：清单、代码、预览、数据跟到新版本', async (page) => {
    await startFromHome(page, base, make('正常'));
    await page.waitForSelector('.code', { timeout: 15_000 });
    const card = await settle(page, 1);
    assert.match(card, /MiniMax M3/);
    assert.match(card, /刷新后数字还在/);
    assert.match(card, /多人同步/);
    assert.match(card, /版本 1，可以试用了/);
    assert.equal(await page.$('.code'), null, '写完应自动切到预览');
    await checkModes(page);
    let frame = await liveFrame(page);
    await frame.click('#add'); await frame.click('#add');
    await page.evaluate(() => [...document.querySelectorAll('.tools button')].find((b) => b.innerText === '手机宽度').click());
    assert.equal(await page.$eval('iframe[data-role=live]', (f) => f.clientWidth), 390);
    assert.equal(await frame.$eval('#n', (e) => e.textContent), '2', '切宽度不该重新加载');
    await page.evaluate(() => [...document.querySelectorAll('.tools button')].find((b) => b.innerText === '重新加载').click());
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(await (await liveFrame(page)).$eval('#n', (e) => e.textContent), '2', '重新加载后数据还在');
    await edit(page, '改一下 场景:正常');
    assert.match(await settle(page, 2), /这次新加的一条\s*有改动/);
    frame = await liveFrame(page);
    assert.equal(await frame.$eval('#n', (e) => e.textContent), '2', '新版本要带上原来的数据');
    await page.reload({ waitUntil: 'networkidle0' });
    assert.deepEqual(await text(page, '.version'), ['版本 2']);
    assert.equal((await page.$$('.run')).length, 2);
  }),

  scene('失败不覆盖：代码截断', (page) => breakIt(page, '截断', /没有写完/)),
  scene('失败不覆盖：网页报错', (page) => breakIt(page, '报错', /missingFunction/)),
  scene('失败不覆盖：按钮没绑事件', (page) => breakIt(page, '没绑事件', /没有反应/)),
  scene('失败不覆盖：引用外网', (page) => breakIt(page, '外链', /外部网址/)),
  scene('失败不覆盖：两个模型都断流', (page) => breakIt(page, '断流', /两个模型都没成功.*中途断开/)),
  scene('失败不覆盖：两个模型都没回应', (page) => breakIt(page, '没回应', /15 秒没有开始输出/, 45_000)),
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
    assert.match(card, /可以试用了/);
  }),
  scene('换备用：余额不足也能认出来', async (page) => {
    await startFromHome(page, base, make('余额'));
    assert.match(await settle(page, 1), /余额不足），已换 DeepSeek Flash/);
  }),
  scene('深度思考：显示正在思考', async (page) => {
    await startFromHome(page, base, make('正常'), '深度思考');
    await page.waitForFunction(() => /正在思考 \d+ 秒/.test(document.querySelector('.steps')?.innerText ?? ''), { timeout: 10_000 });
    assert.match(await settle(page, 1), /MiniMax M4/);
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
    assert.match((await text(page, '.composer-note'))[0], /今天还能做 19 次/);
    assert.equal(await page.evaluate(() => document.cookie), '', '网页脚本读不到编号');
    const other = await (await browser.createBrowserContext()).newPage();
    await other.goto(page.url(), { waitUntil: 'networkidle0' });
    assert.match(await other.evaluate(() => document.body.innerText), /找不到这个项目/);
    assert.equal(await other.$('iframe'), null);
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
await app.stop(); mock.stop();
process.exit(bad ? 1 : 0);
