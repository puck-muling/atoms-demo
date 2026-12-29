// 整套升级和回退：用旧程序做出数据，升到现在这版接着用，再把程序和数据一起退回去。
// OLD_APP 指向旧版源码目录（已经 npm run build）。只走接口和假模型。
import assert from 'node:assert/strict';
import { cpSync, existsSync, readdirSync, rmSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checker, startApp, startMock, tempData } from './server.mjs';
import { Visitor as Now } from './visitor.mjs';

const old = process.env.OLD_APP;
if (!old || !existsSync(join(old, '.next'))) { console.error('先设 OLD_APP，并在那个目录里构建好旧版。'); process.exit(1); }
const { Visitor: Then } = await import(pathToFileURL(join(old, 'tests/visitor.mjs')));
const port = 4319;
const dir = tempData();
const mock = startMock(4395);
let app;
const env = { DATA_DIR: dir };
const run = async (cwd) => {
  const here = process.cwd();
  process.chdir(cwd);
  try { app = await startApp(port, mock.url, env); } finally { process.chdir(here); }
  assert.ok((await fetch(`${app.base}/api/health`)).ok, '服务没有起来');
};
const { check, finish } = checker();
const person = new Then(() => app.base, '10.0.0.1');
const later = new Now(() => app.base, '10.0.0.1');
const copy = `${dir}-整套备份`;
let made;
let before;

await check('旧程序：做一个工具，存一笔数据，停服务后整套备份', async () => {
  await run(old);
  made = await person.make();
  await person.save(made.id, { n: '7' }, 0);
  before = await person.project(made.id);
  assert.equal(before.currentVersion, 1);
  await app.stop();
  cpSync(dir, copy, { recursive: true });
});

await check('升级：旧项目能打开、能改、能画图、能分享、能恢复，数据还在', async () => {
  await run(process.cwd());
  later.cookie = person.cookie;
  const now = await later.project(made.id);
  assert.deepEqual([now.html, now.saved, now.files], [before.html, before.saved, { text: { 'index.html': before.html }, images: {} }]);
  assert.equal((await later.say(made.id, '正常')).last.stage, 'done');
  assert.equal((await later.say(made.id, '画图')).last.stage, 'done');
  const path = `/api/projects/${made.id}/versions`;
  const share = (await later.call(path, { action: 'share', base: 3 })).body;
  assert.equal((await later.call('/api/share', { token: share.token })).body.html, (await later.project(made.id)).html);
  const { ticket } = (await later.call(path, { action: 'prepare', base: 3, change: { restore: 1 } })).body;
  await new Promise((r) => setTimeout(r, 3300));
  assert.equal((await later.call(path, { action: 'save', base: 3, change: { restore: 1 }, ticket, ok: true })).body.number, 4);
  assert.equal((await later.project(made.id)).html, before.html);
  await app.stop();
});

const back = async () => {
  await run(old);
  const again = await person.project(made.id);
  assert.deepEqual([again.currentVersion, again.html, again.saved], [1, before.html, before.saved]);
  assert.equal((await person.say(made.id, '正常')).last.stage, 'done', '退回后还能接着做');
  await app.stop();
};
await check('旧程序打不开新数据库，不会带着错的结构接请求', async () => {
  const here = process.cwd();
  process.chdir(old);
  app = await startApp(port, mock.url, env);
  process.chdir(here);
  assert.equal((await fetch(`${app.base}/api/health`).catch(() => ({ ok: false }))).ok, false);
  await app.stop();
});
await check('回退一：只有自动备份时，换回升级前的数据库', async () => {
  const saved = readdirSync(dir).find((f) => /^app\.db\.v\d+\.bak$/.test(f));
  ['', '-wal', '-shm'].forEach((x) => rmSync(join(dir, `app.db${x}`), { force: true }));
  copyFileSync(join(dir, saved), join(dir, 'app.db'));
  await back();
});
await check('回退二：换回整套备份（数据库、次数、图片一起）', async () => {
  rmSync(dir, { recursive: true });
  cpSync(copy, dir, { recursive: true });
  assert.ok(!existsSync(join(dir, 'images')));
  await back();
});
mock.stop();
finish();
