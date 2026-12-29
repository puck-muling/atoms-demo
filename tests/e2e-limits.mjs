// 只走接口，不开浏览器：访客隔离、同时任务数、默认不限次数，以及设了上限以后拦得住、重启后次数还在。
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checker, KEY, startApp, startMock, tempData } from './server.mjs';
import { uuid, Visitor as Base } from './visitor.mjs';

const dir = tempData();
const mock = startMock(4398);
const env = {
  DATA_DIR: dir, TRUST_PROXY: '1', LIMIT_PER_VISITOR: '20', LIMIT_PER_IP: '40', LIMIT_SITE: '150',
  LIMIT_MSG_PER_VISITOR: '60', LIMIT_MSG_PER_IP: '120', LIMIT_MSG_SITE: '500',
};
let app = await startApp(4313, mock.url, env);
const { check, finish } = checker();
class Visitor extends Base { constructor(ip) { super(() => app.base, ip); } }
const deepseekCalls = () => mock.calls.filter((c) => c.model === 'deepseek-flash').length;
const coded = (scene) => mock.calls.filter((c) => c.scene === scene && !c.planning).length;

const a = new Visitor('10.0.0.1');
await check('编号：HttpOnly，HTTPS 下带 Secure，已有编号不重发', async () => {
  const first = await a.call('/api/me');
  assert.match(first.issued, /HttpOnly; SameSite=Lax$/);
  assert.equal((await a.call('/api/me')).issued, null);
  assert.match((await new Visitor('10.0.0.1').call('/api/me', null, { 'x-forwarded-proto': 'https' })).issued, /Secure/);
  assert.deepEqual(first.body, { messages: 60, builds: 20, fast: true });
});

await check('隔离：拿到别人的项目编号，读、改、写代码、交结果、存数据、删除都不行', async () => {
  const mine = await a.make();
  assert.equal(mine.last.stage, 'done');
  const runId = mine.last.id;
  for (const other of [new Visitor('10.0.0.2'), Object.assign(new Visitor('10.0.0.2'), { cookie: `sid=${uuid()}` })]) {
    const path = `/api/projects/${mine.id}`;
    const tries = await Promise.all([
      other.call(path), other.call(`${path}/plan`, { runId: uuid(), prompt: '改掉' }), other.call(`${path}/plan`, { runId: uuid(), retryOf: runId }),
      other.call(`${path}/code`, { runId }), other.trial(mine.id, runId, mine.candidate),
      other.call(`${path}/data`), other.save(mine.id, { n: '9' }, 0), other.call(path, null, {}, 'DELETE'),
    ]);
    assert.deepEqual(tries.map((t) => t.status), Array(8).fill(404));
    const own = (await new Visitor('10.0.0.2').make());
    assert.equal((await other.call(`/api/projects/${own.id}/code`, { runId })).status, 404);
    assert.deepEqual((await other.call('/api/projects')).body, []);
  }
  const after = await a.project(mine.id);
  assert.deepEqual([after.currentVersion, after.saved.revision], [1, 0]);
});

await check('分两处扣：回答和反问只扣消息，要做的再扣一次制作', async () => {
  const before = await a.me();
  const chat = await a.make('闲聊');
  assert.deepEqual([chat.last.stage, chat.last.kind, chat.last.plan], ['replied', 'answer', null]);
  assert.deepEqual(await a.me(), { ...before, messages: before.messages - 1 });
  assert.equal((await a.call(`/api/projects/${chat.id}/code`, { runId: chat.last.id })).status, 409, '回答不能进写代码');
  const ask = await a.say(chat.id, '反问');
  assert.deepEqual([ask.last.stage, ask.last.kind, ask.last.suggestions], ['replied', 'ask', ['日常开支', '生意进出']]);
  assert.deepEqual(await a.me(), { ...before, messages: before.messages - 2 });
  assert.equal((await a.say(chat.id, '正常')).last.stage, 'done');
  assert.deepEqual(await a.me(), { ...before, messages: before.messages - 3, builds: before.builds - 1 });
  assert.equal((await a.project(chat.id)).currentVersion, 1);
});

await check('反问：同一条反问同时答三遍、反复提交写代码，只做一次、只扣一次', async () => {
  const v = new Visitor('10.0.4.1');
  const { id } = await v.make('反问');
  const before = await v.me();
  const start = () => ({ runId: uuid(), prompt: '日常开支 场景:只做一次', mode: 'fast' });
  const starts = [start(), start(), start()];
  const answers = await Promise.all(starts.map((s) => v.call(`/api/projects/${id}/plan`, s)));
  assert.deepEqual(answers.map((r) => r.status).sort(), [200, 409, 409]);
  const runId = starts[answers.findIndex((r) => r.status === 200)].runId;
  const codes = await Promise.all([1, 2, 3].map(() => v.call(`/api/projects/${id}/code`, { runId })));
  assert.deepEqual(codes.map((r) => r.status).sort(), [200, 409, 409]);
  assert.equal(coded('只做一次'), 1);
  await v.trial(id, runId, codes.find((r) => r.status === 200).candidate);
  assert.deepEqual(await v.me(), { ...before, messages: before.messages - 1, builds: before.builds - 1 });
});

await check('重试不扣次数，最多 3 次，同一次失败不能反复重试', async () => {
  const before = await a.me();
  const failed = await a.make('截断');
  assert.equal(failed.last.stage, 'failed');
  let last = failed.last;
  for (let i = 0; i < 3; i++) {
    const again = await a.finish(failed.id, { retryOf: last.id });
    assert.equal(again.last.stage, 'failed');
    assert.equal((await a.call(`/api/projects/${failed.id}/plan`, { runId: uuid(), retryOf: last.id })).status, 409);
    last = again.last;
  }
  const over = await a.call(`/api/projects/${failed.id}/plan`, { runId: uuid(), retryOf: last.id });
  assert.equal(over.status, 429);
  assert.match(over.body.error, /不能再重试/);
  assert.deepEqual(await a.me(), { ...before, messages: before.messages - 1, builds: before.builds - 1 });
});

await check('同时：一个访客只能跑 1 个，全站最多 5 个，被拦的不扣次数', async () => {
  const before = await a.me();
  const two = await Promise.all([a.open('正常'), a.open('正常')]);
  assert.deepEqual(two.map((r) => r.status).sort(), [201, 409]);
  assert.match(two.find((r) => r.status === 409).body.error, /你有一个任务正在做/);
  assert.equal((await a.me()).messages, before.messages - 1);
  const crowd = Array.from({ length: 5 }, (_, i) => new Visitor(`10.0.1.${i}`));
  const opened = await Promise.all(crowd.map((v) => v.open('正常')));
  assert.deepEqual(opened.map((r) => r.status).sort(), [201, 201, 201, 201, 409]);
  assert.match(opened.find((r) => r.status === 409).body.error, /做的人有点多/);
  await a.finish(two.find((r) => r.status === 201).body.id);
  await Promise.all(opened.map((r, i) => r.status === 201 && crowd[i].finish(r.body.id)));
});

await check('每人 20 次制作：第 21 次不写代码，提示写明，还能聊天', async () => {
  while ((await a.me()).builds > 0) assert.equal((await a.make()).last.stage, 'done');
  const before = await a.me();
  const over = await a.make('超出');
  assert.equal(over.last.stage, 'failed');
  assert.match(over.last.error, /你今天的 20 次制作用完了，明天 0 点（北京时间）恢复。还能接着聊天/);
  assert.equal(coded('超出'), 0);
  assert.equal((await a.say(over.id, '闲聊')).last.stage, 'replied');
  assert.deepEqual(await a.me(), { ...before, messages: before.messages - 2 });
});
await check('每 IP 40 次制作：清掉 Cookie、伪造 X-Forwarded-For 都绕不过', async () => {
  const b = new Visitor('10.0.0.1');
  for (let i = 0; i < 20; i++) assert.equal((await b.make()).last.stage, 'done');
  const c = new Visitor('10.0.0.1');
  const opened = await c.call('/api/projects', { prompt: '做一个 场景:正常' }, { 'x-forwarded-for': '8.8.8.8' });
  const over = await c.finish(opened.body.id);
  assert.match(over.last.error, /你所在的网络今天已经做了 40 次/);
});

await check('每人 60 条消息：第 61 条被拦，提示写明', async () => {
  const v = new Visitor('10.0.5.1');
  const { id } = await v.make('闲聊');
  for (let i = 1; i < 60; i++) assert.equal((await v.say(id, '闲聊')).last.stage, 'replied', `第 ${i + 1} 条`);
  const over = await v.call(`/api/projects/${id}/plan`, { runId: uuid(), prompt: '再来' });
  assert.equal(over.status, 429);
  assert.match(over.body.error, /你今天的 60 条消息用完了/);
  assert.equal((await v.project(id)).runs.length, 60, '被拦的不留记录');
  // 同一个网络 120 条。
  const w = new Visitor('10.0.5.1');
  const next = await w.make('闲聊');
  for (let i = 1; i < 60; i++) await w.say(next.id, '闲聊');
  assert.match((await new Visitor('10.0.5.1').open('闲聊')).body.error, /你所在的网络今天已经发了 120 条消息/);
});

await check('全站 150 次制作：用完后谁都不能再做，还能聊天', async () => {
  let next = 0;
  let full = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (!full && next < 200) {
      const r = await new Visitor(`10.1.${next++}.1`).make();
      if (r.last.stage === 'failed') { full++; assert.match(r.last.error, /今天全站的制作次数用完了/); }
      else assert.equal(r.last.stage, 'done');
    }
  }));
  assert.ok(full > 0);
  assert.equal((await new Visitor('10.2.0.1').make('闲聊')).last.stage, 'replied');
});

await check('重启：次数不清零', async () => {
  const output = app.output;
  const before = await a.me();
  await app.stop();
  app = await startApp(4313, mock.url, env);
  app.output.unshift(...output);
  assert.deepEqual(await a.me(), before);
  assert.equal(before.builds, 0);
  assert.match((await new Visitor('10.9.9.9').make()).last.error, /全站的制作次数用完了/);
});

await check('记录和日志：没有密钥、访客编号、IP；日志和次数记录里没有用户写的内容', async () => {
  const read = (prefix) => readdirSync(dir).filter((f) => f.startsWith(prefix)).map((f) => readFileSync(join(dir, f), 'utf8')).join('');
  const logs = app.output.join('');
  assert.ok(logs.includes('"stage":"done"') && read('app.db').includes('计数器'));
  for (const [name, value] of Object.entries({ 密钥: KEY, 访客编号: a.cookie.slice(4), IP: '10.0.0.1' })) {
    assert.ok(!read('').includes(value) && !logs.includes(value), name);
  }
  assert.ok(!read('usage.db').includes('计数器') && !logs.includes('计数器'), '用户内容');
});

await check('DeepSeek 限 10 个任务：含极速、备用和回答，用完后极速关闭、深度思考照常', async () => {
  await app.stop();
  app = await startApp(4313, mock.url, { DATA_DIR: tempData(), TRUST_PROXY: '1', LIMIT_DEEPSEEK: '10' });
  const v = (i) => new Visitor(`10.0.2.${i}`);
  const swapped = await v(0).make('深度限流', 'deep');
  assert.equal(swapped.last.stage, 'done');
  assert.equal(swapped.last.models.code.model, 'deepseek-flash');
  assert.equal((await v(1).make('闲聊')).last.models.plan.model, 'deepseek-flash');
  for (let i = 2; i <= 9; i++) assert.equal((await v(i).make()).last.stage, 'done', `第 ${i} 个极速`);
  const late = v(20);
  const fresh = await late.me();
  assert.equal(fresh.fast, false);
  const over = await late.open('正常');
  assert.equal(over.status, 429);
  assert.match(over.body.error, /极速今天的次数用完了，换成深度思考/);
  assert.deepEqual(await late.me(), fresh, '被拦的不扣次数');
  const used = deepseekCalls();
  assert.equal((await late.make('正常', 'deep')).last.stage, 'done');
  const noBackup = await late.make('深度限流', 'deep');
  assert.equal(noBackup.last.stage, 'failed');
  assert.match(noBackup.last.error, /备用模型今天的次数也用完了/);
  assert.equal(deepseekCalls(), used, '名额用完后不能再调 DeepSeek');
});

await check('默认不限：同一个人连发 130 条、做 45 次都不拦；旧页面还传“标准”时按极速做', async () => {
  await app.stop();
  app = await startApp(4313, mock.url, { DATA_DIR: tempData(), TRUST_PROXY: '1' });
  const v = new Visitor('10.0.3.1');
  assert.deepEqual(await v.me(), { messages: null, builds: null, fast: true });
  const { id } = await v.make('闲聊');
  for (let i = 0; i < 129; i++) assert.equal((await v.say(id, '闲聊')).last.stage, 'replied', `第 ${i + 2} 条`);
  // 每人最多存 30 个项目，所以在同一个项目里接着改。
  const made = await v.make();
  for (let i = 0; i < 44; i++) assert.equal((await v.say(made.id, '正常')).last.stage, 'done', `第 ${i + 2} 次`);
  assert.deepEqual(await v.me(), { messages: null, builds: null, fast: true });
  const old = await v.make('正常', 'standard');
  assert.deepEqual([old.last.stage, old.last.mode, old.last.models.code.model], ['done', 'fast', 'deepseek-flash']);
});

await app.stop();
mock.stop();
finish();
