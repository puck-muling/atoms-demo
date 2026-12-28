import assert from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkHtml, splitReply } from '../src/lib/app-html.ts';
import { dataBytes, readAppData } from '../src/lib/app-data.ts';
import { keepData, type KeeperState } from '../src/lib/data-keeper.ts';
import { fileName, standalone } from '../src/lib/download.ts';
import { buildSrcDoc, readFrameMessage } from '../src/lib/sandbox.ts';
import { judgeTrial } from '../src/lib/trial.ts';
import type { AppData, TrialResult } from '../src/lib/types.ts';
import { openDatabase, type Migration } from '../src/server/database.ts';
import { HttpError, logError } from '../src/server/errors.ts';
import { Cancelled, streamChat } from '../src/server/models.ts';
import { parsePlan } from '../src/server/plan.ts';
import { Quota, type Who } from '../src/server/quota.ts';
import { identify, networkOf } from '../src/server/visitor.ts';

const HTML = '<!DOCTYPE html>\n<html><head></head><body><p>好</p></body></html>';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';

test('去掉围栏、标记和说明', () => {
  for (const raw of [
    `做好了。\n<app_html>\n${HTML}\n</app_html>`,
    `做好了。\n\n<app_html>\n\`\`\`html\n${HTML}\n\`\`\`\n</app_html>`,
    `做好了。\n\`\`\`html\n${HTML}\n\`\`\``,
    `<think>想</think>做好了。${HTML}`,
  ]) assert.deepEqual(splitReply(raw), { note: '做好了。', html: HTML });
  for (const half of ['<app_ht', '<!DOC', '<!DOCTYPE ', '<!DOCTYPE htm']) assert.equal(splitReply(`做好了。\n${half}`).note, '做好了。');
});

test('不完整、外链、明显缩水的网页都拦下', () => {
  assert.equal(checkHtml(HTML), null);
  assert.equal(checkHtml(HTML.replace('<p>', `${SVG}<a href="https://example.com">链接</a><p>`)), null);
  assert.match(checkHtml('')!, /没有写出/);
  assert.match(checkHtml(HTML.slice(0, -7))!, /没有写完/);
  assert.match(checkHtml(HTML.replace('<p>', '<script src="https://a.com/x.js"></script><p>'))!, /外部网址/);
  assert.match(checkHtml(HTML.replace('<p>', '<style>@import url("//a.com/x.css")</style><p>'))!, /外部网址/);
  assert.match(checkHtml(HTML, { html: HTML.repeat(3), keepsFeatures: true })!, /短了很多/);
  assert.equal(checkHtml(HTML, { html: HTML.repeat(3), keepsFeatures: false }), null);
});

const now = { isEdit: false, justAsked: false };
const plan = (o: object, at = now) => parsePlan(JSON.stringify(o), at);
const BUILD = { kind: 'build', title: '记账', features: ['a', 'b', 'c'], dropped: [] };

test('要做的：标题、功能清单由程序把关', () => {
  const parsed = parsePlan('```json\n' + JSON.stringify(BUILD) + '\n```', now);
  assert.ok(parsed.kind === 'build' && parsed.plan.features.length === 3 && parsed.reply === '');
  assert.throws(() => parsePlan('好的', now), /格式不对/);
  assert.throws(() => plan({ ...BUILD, title: '' }), /缺少标题/);
  assert.throws(() => plan({ ...BUILD, features: ['a'] }), /不完整/);
  assert.equal(plan({ ...BUILD, features: ['a'] }, { ...now, isEdit: true }).kind, 'build');
  const many = plan({ ...BUILD, features: [...'abcdefgh'] });
  assert.ok(many.kind === 'build');
  assert.deepEqual([many.plan.features.length, many.plan.dropped], [6, ['g', 'h']]);
});

test('没写种类、种类不认识，都不当成要做', () => {
  assert.throws(() => plan({ ...BUILD, kind: undefined }), /没有说明/);
  assert.throws(() => plan({ ...BUILD, kind: '做' }), /没有说明/);
});

test('回答：不能空，最多 300 字，建议最多 3 条，太长的不要', () => {
  const answer = (reply: unknown, suggestions?: unknown) => plan({ kind: 'answer', reply, suggestions });
  assert.throws(() => answer(' '), /空的/);
  assert.throws(() => answer(3), /空的/);
  assert.deepEqual(answer('好', ['一', '一', '二', '长'.repeat(30), '三', '四']), { kind: 'answer', reply: '好', suggestions: ['一', '二', '三'] });
  const long = answer('这是一句话。'.repeat(80));
  assert.ok(long.reply.length <= 300 && long.reply.endsWith('。'));
  assert.ok(answer('没有标点'.repeat(100)).reply.length <= 300);
  // 模型在字符串里直接换行，也要能读。
  assert.equal(parsePlan('{"kind": "answer", "reply": "第一行\n第二行 \\"引号\\"", "suggestions": []}', now).reply, '第一行\n第二行 "引号"');
});

test('反问：要有问题和 2 到 4 个选项，刚问过不能再问', () => {
  const ask = { kind: 'ask', question: '记哪类？', options: ['日常', '生意', '旅行', '装修', '其他'] };
  assert.deepEqual(plan(ask), { kind: 'ask', reply: '记哪类？', suggestions: ['日常', '生意', '旅行', '装修'] });
  assert.throws(() => plan({ ...ask, options: ['日常'] }), /不完整/);
  assert.throws(() => plan({ ...ask, question: '' }), /不完整/);
  assert.throws(() => plan(ask, { ...now, justAsked: true }), /刚问过/);
  assert.equal(plan({ kind: 'answer', reply: '好，先不做。' }, { ...now, justAsked: true }).kind, 'answer');
});

// ---------- 试运行 ----------

const trial = async (steps: (judge: ReturnType<typeof judgeTrial>) => void | Promise<void>, wait = 150) => {
  const results: TrialResult[] = [];
  const judge = judgeTrial((r) => results.push(r), 60, 120);
  await steps(judge);
  await sleep(wait);
  return results.map((r) => (r.ok ? 'ok' : r.kind));
};
const fine = { kind: 'report', problem: null } as const;
const broken = { kind: 'error', message: '坏了' } as const;

test('试运行：抢先说没问题不算数，观察期间报错就是失败，定了不再改', async () => {
  assert.deepEqual(await trial((j) => { j.loaded(); j.message(fine); }), ['ok']);
  assert.deepEqual(await trial(async (j) => { j.message(fine); j.loaded(); await sleep(20); j.message(broken); j.message(fine); }), ['runtime']);
  assert.deepEqual(await trial(async (j) => { j.loaded(); j.message(fine); await sleep(90); j.message(broken); }), ['ok'], '定了以后不改');
  assert.deepEqual(await trial((j) => { j.loaded(); j.message(fine); }, 30), [], '时间没到不定结果');
  assert.deepEqual(await trial((j) => { j.message(fine); }), ['stuck'], '页面一直没加载完');
  assert.deepEqual(await trial((j) => { j.loaded(); }), ['stuck'], '一直没有回报');
  assert.deepEqual(await trial((j) => { j.loaded(); j.message(fine); j.message({ kind: 'report', problem: { kind: 'blank', error: '空白' } }); }), ['blank']);
});

test('隔离框发来的内容只认格式对的，存储上限按字节算', () => {
  const read = (body: object) => readFrameMessage({ tag: 'shunshou', ...body });
  assert.deepEqual(read({ kind: 'report', problem: null }), fine);
  for (const problem of [undefined, 0, false, '小工具自己编的话']) assert.equal(read({ kind: 'report', problem }), null);
  assert.equal(readFrameMessage({ kind: 'report', problem: null }), null);
  assert.equal(read({ kind: 'data', data: { a: 1 } }), null);
  assert.equal(read({ kind: 'data', data: { a: '字'.repeat(70_000) } }), null, '7 万个汉字约 205 KB');
  assert.ok(read({ kind: 'data', data: { a: 'x'.repeat(70_000) } }));
  assert.equal(dataBytes({ 键: '值a' }), 7);
  assert.equal(readAppData([]), null);
});

test('下载的网页：没有隔离代码，缺编码和手机宽度就补上，文件名能用', () => {
  const full = '<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width"></head><body>好</body></html>';
  assert.equal(standalone(full), full);
  const fixed = standalone(HTML);
  assert.match(fixed, /<head><meta charset="utf-8"><meta name="viewport"[^>]+><\/head>/);
  assert.match(standalone('<!DOCTYPE html><html lang="zh"><body>好</body></html>'), /<html lang="zh"><head><meta charset/);
  assert.ok(buildSrcDoc(HTML, {}).includes('Content-Security-Policy') && !fixed.includes('Content-Security-Policy') && !fixed.includes('shunshou'));
  assert.equal(fileName('记账/本: "周"?'), '记账 本 周.html');
  assert.equal(fileName('...'), '小工具.html');
});

// ---------- 小工具数据的自动保存 ----------

test('自动保存：合并、断网重试、别处改过就换成最新的、看不见时先不抢', async () => {
  const server = { data: {} as AppData, revision: 0, puts: 0, offline: false, writer: '' };
  const real = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    await sleep(5);
    if (server.offline) throw new TypeError('offline');
    if (!init?.method) return Response.json({ data: server.data, revision: server.revision });
    const body = JSON.parse(String(init.body));
    server.puts++;
    if (body.revision !== server.revision && body.writer !== server.writer) return Response.json({ data: server.data, revision: server.revision }, { status: 409 });
    Object.assign(server, { data: body.data, revision: server.revision + 1, writer: body.writer });
    return Response.json({ revision: server.revision });
  }) as typeof fetch;
  try {
    const states: KeeperState[] = [];
    const replaced: AppData[] = [];
    let visible = true;
    const keeper = keepData('/x', { replace: (d) => replaced.push(d), state: (s) => states.push(s), visible: () => visible }, { between: 10, retry: 20 });
    for (const n of ['1', '2', '3', '4']) keeper.change({ n });
    await sleep(60);
    assert.deepEqual([server.data, server.puts], [{ n: '4' }, 2], '连着改几次只发头尾两次');

    server.offline = true;
    keeper.change({ n: '5' });
    await sleep(30);
    assert.equal(states.at(-1), 'retrying');
    server.offline = false;
    await sleep(60);
    assert.deepEqual([server.data, states.at(-1)], [{ n: '5' }, 'saved']);

    const elsewhere = (n: string) => Object.assign(server, { data: { n }, revision: server.revision + 1, writer: '别处' });
    elsewhere('别处 1');
    keeper.change({ n: '6' });
    await sleep(40);
    assert.deepEqual([server.data, replaced.at(-1), keeper.current(), states.at(-1)], [{ n: '别处 1' }, { n: '别处 1' }, { n: '别处 1' }, 'replaced']);
    keeper.change({ n: '7' });
    await sleep(40);
    assert.deepEqual(server.data, { n: '7' }, '换成最新的以后可以接着存');

    visible = false;
    elsewhere('别处 2');
    keeper.change({ n: '8' });
    await sleep(40);
    assert.deepEqual([server.data, replaced.length], [{ n: '别处 2' }, 1], '看不见时不换也不抢');
    visible = true;
    await keeper.refresh();
    assert.deepEqual([keeper.current(), replaced.length], [{ n: '别处 2' }, 2]);
    elsewhere('别处 3');
    await keeper.refresh();
    assert.deepEqual([keeper.current(), states.at(-1)], [{ n: '别处 3' }, 'saved'], '没有丢东西就不用提示');
  } finally {
    globalThis.fetch = real;
  }
});

// ---------- 数据库升级和日志 ----------

test('升级：先备份；中途失败撤回原样，备份可用；修好后能接着升', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shunshou-unit-'));
  const file = join(dir, 'x.db');
  const first: Migration = (db) => db.exec('CREATE TABLE t (n INTEGER)');
  const second: Migration = (db) => db.exec('ALTER TABLE t ADD COLUMN m INTEGER; UPDATE t SET m = n');
  const broke: Migration = (db) => { db.exec('ALTER TABLE t ADD COLUMN m INTEGER; DELETE FROM t'); throw new Error('中途失败'); };
  const look = (path: string) => {
    const db = new DatabaseSync(path);
    const rows = db.prepare('SELECT * FROM t').all().map((r) => ({ ...r }));
    const { user_version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
    db.close();
    return { rows, user_version };
  };
  try {
    const db = openDatabase(file, [first]);
    db.exec('INSERT INTO t VALUES (7)');
    db.close();
    assert.throws(() => openDatabase(file, [first, broke]), /中途失败/);
    const same = { rows: [{ n: 7 }], user_version: 1 };
    assert.deepEqual(look(file), same);
    assert.deepEqual(look(`${file}.v1.bak`), same);
    openDatabase(file, [first, second]).close();
    assert.deepEqual(look(file), { rows: [{ n: 7, m: 7 }], user_version: 2 });
    assert.throws(() => openDatabase(file, [first]), /比程序新/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('没料到的错误只记类型和位置，不记原文', () => {
  const lines: string[] = [];
  const real = console.error;
  console.error = (line: string) => lines.push(line);
  try { logError('测试', new TypeError('用户写的秘密\n第二行秘密')); } finally { console.error = real; }
  assert.match(lines[0], /"type":"TypeError"/);
  assert.match(lines[0], /unit\.test/);
  assert.doesNotMatch(lines[0], /秘密/);
  assert.ok(new HttpError(400, 'x').status === 400 && !/console\.(log|error)\([^)]*error\)/.test(readFileSync('src/server/harness.ts', 'utf8')));
});

// ---------- 超时规则 ----------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function withServer(handler: RequestListener, work: () => Promise<void>) {
  const server = createServer(handler).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  Object.assign(process.env, { MINIMAX_BASE_URL: url, DEEPSEEK_BASE_URL: url, MINIMAX_API_KEY: 'test', DEEPSEEK_API_KEY: 'test' });
  try { await work(); } finally { server.closeAllConnections(); server.close(); }
}
const chat = (limits: object, model: 'minimax-m3' | 'minimax-m4' = 'minimax-m3', signal = new AbortController().signal) =>
  streamChat(model, [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }], {}, signal,
    { firstMs: 200, idleMs: 200, totalMs: 1000, ...limits });
const openai = (o: object) => `data: ${JSON.stringify(o)}\n\n`;

test('只有思考没有正文，按没有开始输出处理', () => withServer(async (_q, res) => {
  for (let i = 0; i < 20; i++) { res.write(openai({ choices: [{ delta: { reasoning_content: '想' } }] })); await sleep(30); }
}, () => assert.rejects(chat({}), /没有开始输出/)));

test('正文停顿太久算失败', () => withServer((_q, res) => { res.write(openai({ choices: [{ delta: { content: '一' } }] })); },
  () => assert.rejects(chat({}), /停顿超过/)));

test('整步超时算失败', () => withServer(async (_q, res) => {
  for (let i = 0; i < 100 && !res.destroyed; i++) { res.write(openai({ choices: [{ delta: { content: '一' } }] })); await sleep(50); }
}, () => assert.rejects(chat({ totalMs: 400 }), /还没做完/)));

test('没有结束标记就断开，不当成写完', () => withServer((_q, res) => { res.end(openai({ choices: [{ delta: { content: '一' } }] })); },
  () => assert.rejects(chat({}), /中途断开/)));

test('写到长度上限算截断', () => withServer((_q, res) => { res.end(openai({ choices: [{ delta: { content: '一' }, finish_reason: 'length' }] })); },
  () => assert.rejects(chat({}), /被截断/)));

test('深度思考只要一直有返回就继续等', () => withServer(async (_q, res) => {
  const send = (o: object) => res.write(`event: x\ndata: ${JSON.stringify(o)}\n\n`);
  for (let i = 0; i < 6; i++) { send({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '想' } }); await sleep(100); }
  send({ type: 'content_block_delta', delta: { type: 'text_delta', text: '好' } });
  send({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } });
  res.end();
}, async () => assert.equal((await chat({ firstMs: null }, 'minimax-m4')).text, '好')));

test('用户离开时立刻停，不算模型失败', () => withServer(() => {}, async () => {
  const abort = new AbortController();
  setTimeout(() => abort.abort(), 50);
  await assert.rejects(chat({}, 'minimax-m3', abort.signal), Cancelled);
}));

// ---------- 次数和访客 ----------

const CAPS = { visitor: 20, ip: 40, site: 150, deepseek: 10, msg_visitor: 60, msg_ip: 120, msg_site: 500 };
const message = { message: true };
const build = { build: true };
const times = (n: number, work: (i: number) => unknown) => Array.from({ length: n }, (_, i) => work(i));

test('制作每人 20、每 IP 40、全站 150，超了就拦，拦下的不扣；不影响发消息', () => {
  const q = new Quota(':memory:', CAPS);
  const who = (visitor: string, ip: string): Who => ({ visitor, ip });
  assert.deepEqual(new Set(times(20, () => q.charge(who('甲', '1'), build))), new Set([null]));
  assert.equal(q.charge(who('甲', '1'), build), 'visitor');
  assert.equal(q.charge(who('甲', '2'), build), 'visitor', '换网络也还是这个人');
  assert.deepEqual(q.status(who('甲', '1')), { messages: 60, builds: 0, fast: true });
  assert.equal(q.charge(who('甲', '1'), message), null);
  times(20, () => q.charge(who('乙', '1'), build));
  assert.equal(q.charge(who('丙', '1'), build), 'ip', '清掉 Cookie 换新编号，也受 IP 限制');
  assert.equal(q.status(who('丁', '9')).builds, 20);
  times(110, (i) => assert.equal(q.charge(who(`v${i}`, `ip${i}`), build), null));
  assert.equal(q.charge(who('新', '新'), build), 'site');
  assert.equal(q.status(who('新', '新')).builds, 0);
});

test('消息每人 60、每 IP 120、全站 500，单独计数', () => {
  const q = new Quota(':memory:', CAPS);
  times(60, () => assert.equal(q.charge({ visitor: '甲', ip: '1' }, message), null));
  assert.equal(q.charge({ visitor: '甲', ip: '1' }, message), 'msg_visitor');
  times(60, () => q.charge({ visitor: '乙', ip: '1' }, message));
  assert.equal(q.charge({ visitor: '丙', ip: '1' }, message), 'msg_ip');
  times(380, (i) => assert.equal(q.charge({ visitor: `v${i}`, ip: `ip${i}` }, message), null));
  assert.equal(q.charge({ visitor: '新', ip: '新' }, message), 'msg_site');
  assert.deepEqual(q.status({ visitor: '新', ip: '新' }), { messages: 0, builds: 20, fast: true });
});

test('DeepSeek 单独计数，用完不影响标准模式；一项超限就一项都不扣', () => {
  const q = new Quota(':memory:', CAPS);
  const who = { visitor: '甲', ip: '1' };
  times(10, () => assert.equal(q.charge(who, { message: true, deepseek: true }), null));
  assert.equal(q.charge(who, { message: true, deepseek: true }), 'deepseek');
  assert.deepEqual(q.status(who), { messages: 50, builds: 20, fast: false });
  assert.equal(q.charge(who, message), null);
});

test('按北京时间换天；一次任务跨过午夜，消息和制作各算各的那天', () => {
  let clock = Date.parse('2026-12-28T15:59:59Z');
  const q = new Quota(':memory:', { ...CAPS, visitor: 1, msg_visitor: 1 }, () => clock);
  const who = { visitor: '甲', ip: '1' };
  q.charge(who, message);
  q.charge(who, build);
  assert.deepEqual([q.charge(who, message), q.charge(who, build)], ['msg_visitor', 'visitor']);
  clock += 1000;
  assert.deepEqual(q.status(who), { messages: 1, builds: 1, fast: true });
  assert.equal(q.charge(who, build), null, '前一天发的消息，过了午夜才开始写代码');
  assert.deepEqual(q.status(who), { messages: 1, builds: 0, fast: true });
  clock -= 1000;
  assert.deepEqual(q.status(who), { messages: 0, builds: 0, fast: true });
});

test('只有在自己的代理后面才认代理写的请求头', () => {
  const req = (headers: Record<string, string>) => new Request('http://x/', { headers });
  const headers = { 'x-real-ip': '1.2.3.4', 'x-forwarded-for': '9.9.9.9', 'x-forwarded-proto': 'https' };
  delete process.env.TRUST_PROXY;
  assert.equal(identify(req(headers)).who.ip, 'local');
  assert.doesNotMatch(identify(req(headers)).setCookie!, /Secure/);
  process.env.TRUST_PROXY = '1';
  assert.equal(identify(req(headers)).who.ip, '1.2.3.4');
  assert.match(identify(req(headers)).setCookie!, /^sid=[0-9a-f-]{36}; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Lax; Secure$/);
  const id = crypto.randomUUID();
  assert.deepEqual(identify(req({ cookie: `a=1; sid=${id}` })).who.visitor, id);
  assert.notEqual(identify(req({ cookie: 'sid=1' })).who.visitor, '1');
  delete process.env.TRUST_PROXY;
});

test('IPv6 按前 64 位算同一个网络', () => {
  assert.equal(networkOf('::ffff:1.2.3.4'), '1.2.3.4');
  assert.equal(networkOf('2001:db8:1:2:aaaa::1'), networkOf('2001:0db8:0001:0002:ffff:1:2:3'));
  assert.notEqual(networkOf('2001:db8:1:2::1'), networkOf('2001:db8:1:3::1'));
});
