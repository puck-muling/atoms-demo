// 只走接口：数据保存、两个页面抢着存、重启、升级、特别大的请求、重复上报、日志。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checker, startApp, startMock, tempData } from './server.mjs';
import { uuid, Visitor as Base } from './visitor.mjs';

const dir = tempData();
const mock = startMock(4396);
const env = { DATA_DIR: dir, TRUST_PROXY: '1', LIMIT_PER_IP: '1000', LIMIT_PER_VISITOR: '1000', LIMIT_SITE: '1000', LIMIT_MSG_PER_VISITOR: '1000', LIMIT_MSG_PER_IP: '1000' };
let app = await startApp(4315, mock.url, env);
const { check, finish } = checker();
class Visitor extends Base { constructor(ip = '10.0.0.1') { super(() => app.base, ip); } }
const restart = async (how = 'stop', next = env) => { await app[how](); app = await startApp(4315, mock.url, next); };
const KB = 1024;

const a = new Visitor();
let id;
await check('第三版：分享重启后固定版本、无私有字段，异访客拒绝，撤销后失效', async () => {
  const owner = new Visitor('10.0.8.1');
  const guest = new Visitor('10.0.8.2');
  const tool = (await owner.make()).id;
  const path = `/api/projects/${tool}/versions`;
  const saved = await owner.project(tool);
  await owner.save(tool, { private: '只有作者可以读' }, 0);
  const create = { action: 'share', base: 1 };
  const before = await owner.me();
  assert.equal((await owner.call(path, create, { origin: 'null' })).status, 403);
  assert.equal((await guest.call(path)).status, 404);
  assert.equal((await guest.call(path + '?number=1')).status, 404);
  assert.equal((await guest.call(path, create)).status, 404);
  const { token } = (await owner.call(path, create)).body;
  assert.ok(token);
  await restart();
  const shared = await guest.call('/api/share', { token });
  assert.equal(shared.status, 200);
  assert.deepEqual(shared.body, { number: 1, html: saved.html, files: saved.files });
  const revoke = { action: 'revoke', token };
  assert.equal((await guest.call(path, revoke)).status, 404);
  assert.equal((await owner.call(path, revoke)).status, 200);
  assert.equal((await guest.call('/api/share', { token })).status, 404);
  assert.equal((await guest.call('/api/share', { token: tool })).status, 404);
  assert.deepEqual(await owner.me(), before);
  assert.deepEqual((await owner.project(tool)).saved.data, { private: '只有作者可以读' });
});

await check('数据：记一笔，正常重启和突然断电后都还在，别人读不到', async () => {
  id = (await a.make()).id;
  assert.deepEqual((await a.project(id)).saved, { data: {}, revision: 0 });
  assert.deepEqual((await a.save(id, { 账本: '午饭 25 元' }, 0)).body, { revision: 1 });
  for (const how of ['stop', 'kill']) {
    await restart(how);
    const again = await a.project(id);
    assert.deepEqual(again.saved, { data: { 账本: '午饭 25 元' }, revision: 1 }, how);
    assert.deepEqual([again.currentVersion, again.runs.length, again.title], [1, 1, '计数器'], how);
    assert.match(again.html, /<\/html>/);
  }
  assert.equal((await new Visitor().call(`/api/projects/${id}/data`)).status, 404);
});

await check('两个标签页：旧的盖不掉新的，还回最新的那份；同一页面后发先到也不会倒退', async () => {
  assert.equal((await a.save(id, { 账本: '甲改过' }, 1, 1, 'tab-aaaaaaaa')).status, 200);
  const old = await a.save(id, { 账本: '乙是旧的' }, 1, 1, 'tab-bbbbbbbb');
  assert.equal(old.status, 409);
  assert.deepEqual(old.body, { data: { 账本: '甲改过' }, revision: 2 });
  assert.equal((await a.save(id, { 账本: '乙接着改' }, 2, 2, 'tab-bbbbbbbb')).status, 200);
  assert.equal((await a.save(id, { 账本: '乙第 4 次' }, 3, 4, 'tab-bbbbbbbb')).status, 200);
  assert.equal((await a.save(id, { 账本: '乙第 3 次，晚到' }, 3, 3, 'tab-bbbbbbbb')).status, 200);
  assert.equal((await a.project(id)).saved.data.账本, '乙第 4 次');
  const same = await Promise.all(Array.from({ length: 8 }, (_, i) => a.save(id, { 账本: `抢 ${i}` }, 4, 1, `tab-race-${i}aaaa`)));
  assert.deepEqual(same.map((r) => r.status).sort(), [200, ...Array(7).fill(409)]);
});

await check('上限 200 KB 按字节算：汉字算 3 个；格式不对的不收', async () => {
  const { revision } = (await a.project(id)).saved;
  const save = (data) => a.save(id, data, revision, 1, uuid());
  assert.equal((await save({ k: '字'.repeat(Math.floor((200 * KB - 1) / 3) + 1) })).status, 413);
  assert.equal((await save({ k: '字'.repeat(Math.floor((200 * KB - 1) / 3)) })).status, 200);
  for (const data of [null, [], '文字', { n: 1 }, { n: null }]) assert.equal((await save(data)).status, 400, JSON.stringify(data));
  assert.equal((await a.call(`/api/projects/${id}/data`, { data: {}, revision: '1', seq: 1, writer: 'tab-aaaaaaaa' }, {}, 'PUT')).status, 400);
  assert.equal((await a.call(`/api/projects/${id}/data`, { data: {} }, { origin: 'https://evil.example' }, 'PUT')).status, 403);
  assert.equal((await a.call(`/api/projects/${id}`, null, { origin: 'https://evil.example' }, 'DELETE')).status, 403);
});

/** 不写大小、一直发，看发出去多少才被断开。 */
const flood = (path, method, totalMb, headers = {}) => new Promise((resolve) => {
  const req = request(app.base + path, { method, headers: { 'content-type': 'application/json', cookie: a.cookie, 'x-real-ip': a.ip, ...headers } });
  let sent = 0;
  let status = 0;
  const done = () => resolve({ status, sentMb: sent / KB / KB });
  req.on('response', (res) => { status = res.statusCode; res.resume(); res.on('end', () => { req.destroy(); done(); }); });
  req.on('error', done);
  const piece = Buffer.alloc(256 * KB, 32);
  const push = () => {
    while (!req.destroyed && sent < totalMb * KB * KB) { sent += piece.length; if (!req.write(piece)) return req.once('drain', push); }
    if (!req.destroyed) req.end();
  };
  push();
});
const memory = () => Number(execFileSync('ps', ['-o', 'rss=', '-p', String(app.pid)])) / KB;

await check('特别大的请求：30 MB 边收边断，内存不跟着涨', async () => {
  await a.me();
  const before = memory();
  let peak = before;
  const timer = setInterval(() => { peak = Math.max(peak, memory()); }, 50);
  const tries = [];
  for (let i = 0; i < 5; i++) {
    tries.push(await flood('/api/projects', 'POST', 30));
    tries.push(await flood(`/api/projects/${id}/data`, 'PUT', 30));
    tries.push(await flood('/api/projects', 'POST', 30, { 'content-length': '20' }).catch(() => ({ status: 0, sentMb: 0 })));
  }
  await new Promise((r) => setTimeout(r, 500));
  clearInterval(timer);
  console.log(`  内存 ${before.toFixed(0)} MB，最高 ${peak.toFixed(0)} MB；每次发出`, tries.slice(0, 3).map((t) => `${t.sentMb.toFixed(1)} MB → ${t.status}`).join('，'));
  for (const [i, t] of tries.entries()) if (i % 3 < 2) assert.ok((t.status === 413 || t.status === 0) && t.sentMb < 30, JSON.stringify(t));
  assert.ok(peak - before < 60, `涨了 ${(peak - before).toFixed(0)} MB`);
  const padded = (path, method, size) => fetch(app.base + path, {
    method, headers: { 'content-type': 'application/json', cookie: a.cookie, 'x-real-ip': a.ip }, body: JSON.stringify({ prompt: ' ', pad: 'x'.repeat(size) }),
  }).then((r) => r.status);
  assert.equal(await padded('/api/projects', 'POST', 60 * KB), 400);
  assert.equal(await padded('/api/projects', 'POST', 65 * KB), 413);
  assert.equal(await padded(`/api/projects/${id}/data`, 'PUT', 1000 * KB), 400);
  assert.equal(await padded(`/api/projects/${id}/data`, 'PUT', 1025 * KB), 413);
});

await check('试运行：自动修两次、修不好不再修、重复上报不改、日志不记报错原文', async () => {
  const start = async (scene) => {
    const opened = await a.open(scene);
    const path = `/api/projects/${opened.body.id}`;
    const runId = (await a.project(opened.body.id)).runs[0].id;
    await a.call(`${path}/plan`, { runId, mode: 'standard' });
    let { candidate } = await a.call(`${path}/code`, { runId });
    const fix = async () => { const r = await a.call(`${path}/repair`, { runId }); candidate = r.candidate ?? candidate; return r; };
    const end = async (body, mark = candidate) => {
      const r = await a.trial(opened.body.id, runId, mark, body);
      return [r.status, r.body.runs?.[0].stage, r.body.currentVersion];
    };
    return { path, runId, end, fix, mark: () => candidate };
  };
  const good = await start('正常');
  for (const body of [{}, { ok: 'true' }, { ok: 1 }, { ok: false }, { ok: false, kind: '随便' }]) assert.equal((await good.end(body))[0], 400, JSON.stringify(body));
  const many = await Promise.all(Array.from({ length: 8 }, () => good.end({ ok: true })));
  many.forEach((r) => assert.deepEqual(r, [200, 'done', 1]));
  assert.deepEqual(await good.end({ ok: false, kind: 'runtime', error: 'x' }), [200, 'done', 1]);

  // 第一次报 runtime 进入 repairing，重复上报不改，修完后仍报错才失败，且不再二修。
  const poor = await start('正常');
  const marker = '隐私标记 someone@example.com /Users/someone/secret';
  assert.deepEqual(await poor.end({ ok: false, kind: 'runtime', error: marker }), [200, 'repairing', 0]);
  const dup = await Promise.all([
    poor.end({ ok: false, kind: 'runtime', error: marker }),
    poor.end({ ok: true }),
  ]);
  dup.forEach((r) => assert.deepEqual(r, [200, 'repairing', 0]));
  const first = poor.mark();
  assert.equal((await poor.fix()).last.stage, 'trial');
  // 第一份成品的结果晚到：编号、轮次、指纹有一样对不上都不算。
  const second = poor.mark();
  assert.deepEqual([first.round, second.round], [1, 2]);
  for (const mark of [first, { ...second, round: 1 }, { ...second, fingerprint: first.id }, { ...second, id: first.id }]) {
    assert.deepEqual(await poor.end({ ok: true }, mark), [200, 'trial', 0]);
    assert.deepEqual(await poor.end({ ok: false, kind: 'runtime', error: '旧的' }, mark), [200, 'trial', 0]);
  }
  assert.equal((await a.call(`${poor.path}/repair`, { runId: poor.runId })).status, 409);
  assert.deepEqual(await poor.end({ ok: false, kind: 'runtime', error: marker }), [200, 'repairing', 0]);
  assert.equal((await poor.fix()).last.stage, 'trial');
  assert.deepEqual(await poor.end({ ok: false, kind: 'runtime', error: marker }), [200, 'failed', 0]);
  assert.deepEqual(await poor.end({ ok: true }), [200, 'failed', 0]);

  // stuck 卡死直接失败，不进入自动修复。
  const stuck = await start('正常');
  assert.deepEqual(await stuck.end({ ok: false, kind: 'stuck', error: '卡死' }), [200, 'failed', 0]);

  const logs = app.output.join('');
  assert.ok(logs.includes('试运行：runtime') && !logs.includes('隐私标记') && !logs.includes('someone'));
});

await check('自动修复：修好不扣消息和制作次数，修的时候重启标成中断且清掉候选代码', async () => {
  const v = new Visitor('10.0.6.1');
  let mark;
  const go = async (pid, step, body) => { const r = await v.call(`/api/projects/${pid}/${step}`, body); mark = r.candidate ?? mark; return r; };
  const before = await v.me();
  const opened = await v.open('修好');
  const pid = opened.body.id;
  const runId = (await v.project(pid)).runs[0].id;
  await v.call(`/api/projects/${pid}/plan`, { runId, mode: 'standard' });
  await go(pid, 'code', { runId });
  assert.equal((await v.trial(pid, runId, mark, { ok: false, kind: 'runtime', error: 'missingFunction' })).body.runs[0].stage, 'repairing');
  assert.equal((await go(pid, 'repair', { runId })).last.stage, 'trial');
  assert.equal((await v.trial(pid, runId, mark, { ok: true })).body.currentVersion, 1);
  assert.deepEqual(await v.me(), { ...before, messages: before.messages - 1, builds: before.builds - 1 });

  const opened2 = await v.open('修的时候慢');
  const pid2 = opened2.body.id;
  const runId2 = (await v.project(pid2)).runs[0].id;
  await v.call(`/api/projects/${pid2}/plan`, { runId: runId2, mode: 'standard' });
  await go(pid2, 'code', { runId: runId2 });
  await v.trial(pid2, runId2, mark, { ok: false, kind: 'runtime', error: 'missingFunction' });
  const cut = v.call(`/api/projects/${pid2}/repair`, { runId: runId2 }).catch(() => {});
  await new Promise((r) => setTimeout(r, 800));
  const beforeRestart = await v.me();
  await restart('kill');
  await cut;
  const [run2] = (await v.project(pid2)).runs;
  assert.deepEqual([run2.stage, run2.error], ['interrupted', '服务重启了，这次没有做完，可以重试。']);
  const db = new DatabaseSync(join(dir, 'app.db'), { readOnly: true });
  assert.equal(db.prepare('SELECT count(*) AS n FROM runs WHERE candidate IS NOT NULL').get().n, 0);
  db.close();
  // 重试：重新写代码、触发修复并最终做成，制作次数不重复扣。
  await v.call(`/api/projects/${pid2}/plan`, { runId: uuid(), retryOf: runId2, mode: 'standard' });
  const retryRunId = (await v.project(pid2)).runs.at(-1).id;
  await go(pid2, 'code', { runId: retryRunId });
  await v.trial(pid2, retryRunId, mark, { ok: false, kind: 'runtime', error: 'missingFunction' });
  await go(pid2, 'repair', { runId: retryRunId });
  assert.equal((await v.trial(pid2, retryRunId, mark, { ok: true })).body.currentVersion, 1);
  assert.deepEqual(await v.me(), beforeRestart);
});

await check('第四版：多文件、图片、步骤都存得住；重启后一样；别人拿到编号也看不到图', async () => {
  const v = new Visitor('10.0.11.1');
  const other = new Visitor('10.0.11.2');
  const made = await v.make('图文');
  const path = `/api/projects/${made.id}`;
  const before = await v.project(made.id);
  assert.deepEqual([Object.keys(before.files.text), Object.keys(before.files.images)],
    [['index.html', 'scripts/app.js', 'scripts/store.js', 'styles/main.css'], ['assets/sunrise.jpg']]);
  assert.deepEqual(before.runs[0].steps.map((s) => `${s.kind}:${s.state}`),
    ['plan:done', 'image:done', 'write:done', 'write:done', 'write:done', 'write:done', 'check:done', 'trial:done']);
  const image = before.files.images['assets/sunrise.jpg'];
  const get = (who, p) => fetch(app.base + p, { headers: { cookie: who.cookie, 'x-real-ip': who.ip } });
  await restart('kill');
  assert.deepEqual((await v.project(made.id)), before);
  const mine = await get(v, `${path}/images/${image}`);
  assert.deepEqual([mine.status, mine.headers.get('content-type'), mine.headers.get('x-content-type-options')], [200, 'image/jpeg', 'nosniff']);
  await other.me();
  for (const p of [`${path}/images/${image}`, `${path}/images/${uuid()}`, `${path}/images/..%2F..%2Fapp.db`]) assert.equal((await get(other, p)).status, 404, p);
  const { token } = (await v.call(`${path}/versions`, { action: 'share', base: 1 })).body;
  const shared = (t, i = image) => fetch(`${app.base}/api/share/image`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: t, image: i }) });
  const open = await shared(token);
  assert.deepEqual([open.status, open.headers.get('cache-control')], [200, 'no-store']);
  assert.equal((await shared(uuid())).status, 404);
  assert.equal((await shared(token, uuid())).status, 404);
  await v.call(`${path}/versions`, { action: 'revoke', token });
  assert.equal((await shared(token)).status, 404, '撤销后图片也打不开');
  // 接着改：只改了一段，图片和别的文件都还在。
  assert.equal((await v.say(made.id, '图文')).last.stage, 'done');
  const next = await v.project(made.id);
  assert.match(next.files.text['styles/main.css'], /font-size: 20px/);
  assert.deepEqual([next.currentVersion, next.files.images, next.files.text['scripts/app.js']], [2, before.files.images, before.files.text['scripts/app.js']]);
});

await check('第四版：生图中途断开、服务重启，都不重复提交，也不重复扣次数', async () => {
  const v = new Visitor('10.0.12.1');
  const images = () => mock.calls.filter((c) => c.url === '/v1/images/generations').length;
  const start = async () => {
    const pid = (await v.open('画图慢')).body.id;
    const runId = (await v.project(pid)).runs[0].id;
    await v.call(`/api/projects/${pid}/plan`, { runId, mode: 'standard' });
    const leave = new AbortController();
    const job = fetch(`${app.base}/api/projects/${pid}/code`, { method: 'POST', signal: leave.signal, headers: { 'content-type': 'application/json', cookie: v.cookie, 'x-real-ip': v.ip }, body: JSON.stringify({ runId }) }).then((r) => r.text()).catch(() => {});
    await new Promise((r) => setTimeout(r, 700));
    return { pid, runId, leave, job };
  };
  // 页面断开：图照样画完，重试直接用。
  const before = images();
  const one = await start();
  one.leave.abort();
  await one.job;
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await v.project(one.pid)).runs[0].stage, 'interrupted');
  const again = await v.finish(one.pid, { retryOf: one.runId });
  assert.deepEqual([again.last.stage, images() - before], ['done', 1]);
  // 服务重启：结果不明，重试说清楚，不再提交。
  const two = await start();
  await restart('kill');
  await two.job;
  const lost = await v.finish(two.pid, { retryOf: two.runId });
  assert.equal(lost.last.stage, 'failed');
  assert.match(lost.last.error, /结果不明/);
  assert.equal(images() - before, 2);
});

await check('没做成的候选代码不留', async () => {
  await a.make('截断');
  const db = new DatabaseSync(join(dir, 'app.db'), { readOnly: true });
  assert.equal(db.prepare('SELECT count(*) AS n FROM runs WHERE candidate IS NOT NULL').get().n, 0);
  db.close();
});

await check('重启：没做完的标成中断，重试接着做，制作次数不重复扣', async () => {
  const v = new Visitor('10.0.7.1');
  const opened = await v.open('慢');
  const path = `/api/projects/${opened.body.id}`;
  const runId = (await v.project(opened.body.id)).runs[0].id;
  await v.call(`${path}/plan`, { runId, mode: 'standard' });
  const cut = v.call(`${path}/code`, { runId }).catch(() => {});
  await new Promise((r) => setTimeout(r, 1500));
  const before = await v.me();
  await restart('kill');
  await cut;
  const [run] = (await v.project(opened.body.id)).runs;
  assert.deepEqual([run.stage, run.error], ['interrupted', '服务重启了，这次没有做完，可以重试。']);
  assert.equal((await v.finish(opened.body.id, { retryOf: runId })).last.stage, 'done');
  assert.deepEqual(await v.me(), before);
});

await check('项目：列表按最近打开排，能删，最多 30 个；先清只聊过天的，做出过东西的不替用户删', async () => {
  const v = new Visitor('10.0.8.1');
  const chat = await v.make('闲聊');
  const first = await v.make();
  for (let i = 0; i < 28; i++) await v.open('闲聊').then((r) => v.finish(r.body.id));
  await v.project(first.id);
  let list = (await v.call('/api/projects')).body;
  assert.deepEqual([list.length, list[0].id, list[0].title], [30, first.id, '计数器']);
  await v.make('闲聊');
  list = (await v.call('/api/projects')).body;
  assert.equal(list.length, 30);
  assert.ok(!list.some((p) => p.id === chat.id) && list.some((p) => p.id === first.id));
  assert.equal((await v.call(`/api/projects/${first.id}`, null, {}, 'DELETE')).status, 204);
  assert.equal((await v.call(`/api/projects/${first.id}`)).status, 404);
  for (let i = 0; i < 30; i++) assert.equal((await v.make()).last.stage, 'done');
  const full = await v.open('正常');
  assert.equal(full.status, 409);
  assert.match(full.body.error, /每人最多存 30 个项目，先在首页删掉一个/);
});

await check('清理：30 天没打开的清掉，小工具数据一起清，别的不动', async () => {
  const db = new DatabaseSync(join(dir, 'app.db'));
  db.prepare('UPDATE projects SET opened_at = ? WHERE id = ?').run(Date.now() - 31 * 86_400_000, id);
  const kept = db.prepare('SELECT count(*) AS n FROM projects').get().n;
  await a.make('闲聊');
  assert.equal(db.prepare('SELECT count(*) AS n FROM projects').get().n, kept);
  assert.equal(db.prepare('SELECT count(*) AS n FROM app_data WHERE project_id = ?').get(id).n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM versions WHERE project_id = ?').get(id).n, 0);
  db.close();
  assert.equal((await a.call(`/api/projects/${id}`)).status, 404);
});

// ---------- 从第一版升级。V1_USAGE 指向第一版真实写出的 usage.db 时用它，否则按第一版的建表语句造一份 ----------

const old = tempData();
const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
const counts = (file) => {
  const db = new DatabaseSync(file, { readOnly: true });
  const rows = db.prepare('SELECT day, scope, key, count FROM usage_daily ORDER BY scope, key').all().map((r) => ({ ...r }));
  const version = db.prepare('PRAGMA user_version').get().user_version;
  db.close();
  return { rows, version };
};
// 最近的记录可能还在 -wal 里，三个文件要一起拿。
if (process.env.V1_USAGE) ['', '-wal', '-shm'].forEach((x) => existsSync(process.env.V1_USAGE + x) && copyFileSync(process.env.V1_USAGE + x, join(old, `usage.db${x}`)));
else {
  const db = new DatabaseSync(join(old, 'usage.db'));
  db.exec(`CREATE TABLE usage_daily (day TEXT NOT NULL, scope TEXT NOT NULL, key TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (day, scope, key));
    CREATE TABLE meta (name TEXT PRIMARY KEY, value TEXT NOT NULL);`);
  db.prepare("INSERT INTO meta VALUES ('salt', 'abc')").run();
  db.prepare("INSERT INTO usage_daily VALUES (?, 'site', 'all', 37), (?, 'deepseek', 'all', 4)").run(day, day);
  db.close();
}
const before = counts(join(old, 'usage.db'));

await check('升级：第一版的次数一条不变，自动备份一份，备份能直接用', async () => {
  const site = before.rows.find((r) => r.day === day && r.scope === 'site').count;
  await restart('stop', { DATA_DIR: old, TRUST_PROXY: '1', LIMIT_SITE: String(site + 1), LIMIT_PER_IP: '1000', LIMIT_PER_VISITOR: '1000' });
  const after = counts(join(old, 'usage.db'));
  assert.deepEqual(after.rows, before.rows);
  assert.deepEqual([before.version, after.version], [0, 1]);
  assert.deepEqual(counts(join(old, 'usage.db.v0.bak')), before);
  assert.equal((await new Visitor('10.0.9.1').me()).builds, 1, '全站已用次数接着算');
  console.log(`  全站已用 ${site} 次，升级后仍是 ${site} 次；目录里有`, readdirSync(old).filter((f) => !/-(wal|shm)$/.test(f)).join('、'));
});

await app.stop();
mock.stop();
finish();
