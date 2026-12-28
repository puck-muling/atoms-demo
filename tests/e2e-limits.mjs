// 只走接口，不开浏览器：访客隔离、每天次数、同时任务数、重启后次数还在。上限用默认值。
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { KEY, startApp, startMock, tempData } from './server.mjs';

const dir = tempData();
const mock = startMock(4398);
const env = { DATA_DIR: dir, TRUST_PROXY: '1' };
let app = await startApp(4313, mock.url, env);
let bad = 0;
const check = async (name, work) => {
  const began = Date.now();
  try { await work(); console.log('通过', name, `${((Date.now() - began) / 1000).toFixed(1)}s`); }
  catch (error) { bad++; console.log('没过', name, String(error.message).slice(0, 400)); }
};

class Visitor {
  constructor(ip) { this.ip = ip; this.cookie = ''; }
  async call(path, body, headers = {}) {
    const res = await fetch(app.base + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-real-ip': this.ip, cookie: this.cookie, ...(body && { 'content-type': 'application/json' }), ...headers },
      body: body && JSON.stringify(body),
    });
    const issued = res.headers.get('set-cookie');
    if (issued) this.cookie = issued.split(';')[0];
    const raw = await res.text();
    const rows = raw.trim().split('\n').map((l) => JSON.parse(l));
    return { status: res.status, issued, body: rows[0], last: rows.filter((r) => r.t === 'run').at(-1)?.run };
  }
  me = async () => (await this.call('/api/me')).body;
  open = (scene, mode = 'standard') => this.call('/api/projects', { prompt: `做一个计数器 场景:${scene}`, mode });
  /** 把一次已经登记的任务做到底。 */
  async finish(id, start) {
    const runId = start?.runId ?? (await this.call(`/api/projects/${id}`)).body.runs.at(-1).id;
    const planned = await this.call(`/api/projects/${id}/plan`, { mode: 'standard', ...start, runId });
    if (planned.last?.stage !== 'planned') return planned;
    const coded = await this.call(`/api/projects/${id}/code`, { runId });
    if (coded.last?.stage === 'trial') {
      const { body } = await this.call(`/api/projects/${id}/trial`, { runId, ok: true });
      return { ...coded, last: body.runs.at(-1) };
    }
    return coded;
  }
  async make(scene = '正常', mode) {
    const opened = await this.open(scene, mode);
    return opened.status === 201 ? { id: opened.body.id, ...(await this.finish(opened.body.id)) } : opened;
  }
}
const uuid = () => crypto.randomUUID();
const deepseekCalls = () => mock.calls.filter((c) => c.model === 'deepseek-flash').length;

const a = new Visitor('10.0.0.1');
await check('编号：HttpOnly，HTTPS 下带 Secure，已有编号不重发', async () => {
  const first = await a.call('/api/me');
  assert.match(first.issued, /HttpOnly; SameSite=Lax$/);
  assert.equal((await a.call('/api/me')).issued, null);
  assert.match((await new Visitor('10.0.0.1').call('/api/me', null, { 'x-forwarded-proto': 'https' })).issued, /Secure/);
  assert.deepEqual(first.body, { left: 20, fast: true });
});

await check('隔离：拿到别人的项目编号，读、改、写代码、交结果都不行', async () => {
  const mine = await a.make();
  assert.equal(mine.last.stage, 'done');
  const runId = mine.last.id;
  for (const other of [new Visitor('10.0.0.2'), Object.assign(new Visitor('10.0.0.2'), { cookie: `sid=${uuid()}` })]) {
    const path = `/api/projects/${mine.id}`;
    const tries = await Promise.all([
      other.call(path), other.call(`${path}/plan`, { runId: uuid(), prompt: '改掉' }), other.call(`${path}/plan`, { runId: uuid(), retryOf: runId }),
      other.call(`${path}/code`, { runId }), other.call(`${path}/trial`, { runId, ok: true }),
    ]);
    assert.deepEqual(tries.map((t) => t.status), [404, 404, 404, 404, 404]);
    const own = (await new Visitor('10.0.0.2').make());
    assert.equal((await other.call(`/api/projects/${own.id}/code`, { runId })).status, 404);
  }
  assert.equal((await a.call(`/api/projects/${mine.id}`)).body.currentVersion, 1);
});

await check('重试不扣次数，最多 3 次，同一次失败不能反复重试', async () => {
  const before = (await a.me()).left;
  const failed = await a.make('截断');
  assert.equal(failed.last.stage, 'failed');
  let last = failed.last;
  for (let i = 0; i < 3; i++) {
    const again = await a.finish(failed.id, { runId: uuid(), retryOf: last.id });
    assert.equal(again.last.stage, 'failed');
    assert.equal((await a.call(`/api/projects/${failed.id}/plan`, { runId: uuid(), retryOf: last.id })).status, 409);
    last = again.last;
  }
  const over = await a.call(`/api/projects/${failed.id}/plan`, { runId: uuid(), retryOf: last.id });
  assert.equal(over.status, 429);
  assert.match(over.body.error, /已经重试 3 次/);
  assert.equal((await a.me()).left, before - 1);
});

await check('同时：一个访客只能跑 1 个，全站最多 5 个，被拦的不扣次数', async () => {
  const before = (await a.me()).left;
  const two = await Promise.all([a.open('正常'), a.open('正常')]);
  assert.deepEqual(two.map((r) => r.status).sort(), [201, 409]);
  assert.match(two.find((r) => r.status === 409).body.error, /你有一个任务正在做/);
  assert.equal((await a.me()).left, before - 1);
  const crowd = Array.from({ length: 5 }, (_, i) => new Visitor(`10.0.1.${i}`));
  const opened = await Promise.all(crowd.map((v) => v.open('正常')));
  assert.deepEqual(opened.map((r) => r.status).sort(), [201, 201, 201, 201, 409]);
  assert.match(opened.find((r) => r.status === 409).body.error, /做的人有点多/);
  await a.finish(two.find((r) => r.status === 201).body.id);
  await Promise.all(opened.map((r, i) => r.status === 201 && crowd[i].finish(r.body.id)));
});

await check('每人 20 次：第 21 次被拦，提示写明', async () => {
  while ((await a.me()).left > 0) assert.equal((await a.make()).last.stage, 'done');
  const over = await a.open('正常');
  assert.equal(over.status, 429);
  assert.match(over.body.error, /你今天的 20 次用完了/);
});
await check('每 IP 40 次：清掉 Cookie、伪造 X-Forwarded-For 都绕不过', async () => {
  const b = new Visitor('10.0.0.1');
  for (let i = 0; i < 20; i++) assert.equal((await b.make()).last.stage, 'done');
  const c = await new Visitor('10.0.0.1').call('/api/projects', { prompt: 'x' }, { 'x-forwarded-for': '8.8.8.8' });
  assert.equal(c.status, 429);
  assert.match(c.body.error, /你所在的网络今天已经用了 40 次/);
});

await check('DeepSeek 每天 10 个任务：含极速和备用，用完后极速关闭、标准照常', async () => {
  const v = (i) => new Visitor(`10.0.2.${i}`);
  const swapped = await v(0).make('限流');
  assert.equal(swapped.last.stage, 'done');
  assert.equal(swapped.last.models.code.model, 'deepseek-flash');
  for (let i = 1; i <= 9; i++) assert.equal((await v(i).make('正常', 'fast')).last.stage, 'done', `第 ${i} 个极速`);
  const late = v(20);
  assert.equal((await late.me()).fast, false);
  const over = await late.open('正常', 'fast');
  assert.equal(over.status, 429);
  assert.match(over.body.error, /极速今天的次数用完了，换成标准或深度思考/);
  assert.equal((await late.me()).left, 20, '被拦的不扣次数');
  const used = deepseekCalls();
  assert.equal((await late.make()).last.stage, 'done');
  const noBackup = await late.make('限流');
  assert.equal(noBackup.last.stage, 'failed');
  assert.match(noBackup.last.error, /备用模型今天的次数也用完了/);
  assert.equal(deepseekCalls(), used, '名额用完后不能再调 DeepSeek');
});

await check('全站 150 次：用完后谁都不能再开始', async () => {
  let next = 0;
  let full = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (!full && next < 200) {
      const r = await new Visitor(`10.1.${next++}.1`).make();
      if (r.status === 429) { full++; assert.match(r.body.error, /今天全站的次数用完了/); }
      else assert.equal(r.last.stage, 'done');
    }
  }));
  assert.ok(full > 0);
});

await check('重启：次数不清零', async () => {
  const before = app.output;
  await app.stop();
  app = await startApp(4313, mock.url, env);
  app.output.unshift(...before);
  assert.equal((await a.me()).left, 0);
  assert.equal((await a.me()).fast, false);
  assert.equal((await new Visitor('10.9.9.9').open('正常')).status, 429);
});

await check('记录和日志：没有密钥、访客编号、IP 和用户写的内容', async () => {
  const files = readdirSync(dir).map((f) => readFileSync(join(dir, f), 'latin1')).join('');
  const logs = app.output.join('');
  assert.ok(logs.includes('"stage":"done"'));
  for (const [name, value] of Object.entries({ 密钥: KEY, 访客编号: a.cookie.slice(4), IP: '10.0.0.1', 用户内容: '计数器' })) {
    assert.ok(!files.includes(value) && !logs.includes(value), name);
  }
});

await app.stop();
mock.stop();
console.log(`没过 ${bad}`);
process.exit(bad ? 1 : 0);
