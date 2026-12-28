import assert from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { checkHtml, splitReply } from '../src/lib/app-html.ts';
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
  assert.equal(splitReply('做好了。\n<app_ht').note, '做好了。');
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

test('规划结果由程序把关', () => {
  const ok = { title: '记账', features: ['a', 'b', 'c'], dropped: [], voice: {}, unsupported: null };
  assert.equal(parsePlan('```json\n' + JSON.stringify(ok) + '\n```', false).features.length, 3);
  assert.throws(() => parsePlan('好的', false), /格式不对/);
  assert.throws(() => parsePlan(JSON.stringify({ ...ok, title: '' }), false), /缺少标题/);
  assert.throws(() => parsePlan(JSON.stringify({ ...ok, features: ['a'] }), false), /不完整/);
  const many = parsePlan(JSON.stringify({ ...ok, features: [...'abcdefgh'] }), false);
  assert.deepEqual([many.features.length, many.dropped], [6, ['g', 'h']]);
  assert.equal(parsePlan(JSON.stringify({ title: '', features: [], unsupported: '做不了' }), false).unsupported, '做不了');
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

const CAPS = { visitor: 20, ip: 40, site: 150, deepseek: 10 };
const task = { task: true, deepseek: false };
const times = (n: number, work: (i: number) => unknown) => Array.from({ length: n }, (_, i) => work(i));

test('每人 20、每 IP 40、全站 150，超了就拦，拦下的不扣', () => {
  const q = new Quota(':memory:', CAPS);
  const who = (visitor: string, ip: string): Who => ({ visitor, ip });
  assert.deepEqual(new Set(times(20, () => q.charge(who('甲', '1'), task))), new Set([null]));
  assert.equal(q.charge(who('甲', '1'), task), 'visitor');
  assert.equal(q.charge(who('甲', '2'), task), 'visitor', '换网络也还是这个人');
  times(20, () => q.charge(who('乙', '1'), task));
  assert.equal(q.charge(who('丙', '1'), task), 'ip', '清掉 Cookie 换新编号，也受 IP 限制');
  assert.equal(q.status(who('丁', '9')).left, 20);
  times(110, (i) => assert.equal(q.charge(who(`v${i}`, `ip${i}`), task), null));
  assert.equal(q.charge(who('新', '新'), task), 'site');
  assert.equal(q.status(who('新', '新')).left, 0);
});

test('DeepSeek 单独计数，用完不影响标准模式；任务没开始就退回', () => {
  const q = new Quota(':memory:', CAPS);
  const who = { visitor: '甲', ip: '1' };
  times(10, () => assert.equal(q.charge(who, { task: true, deepseek: true }), null));
  assert.equal(q.charge(who, { task: true, deepseek: true }), 'deepseek');
  assert.deepEqual(q.status(who), { left: 10, fast: false });
  assert.equal(q.charge(who, task), null);
  q.refund(who, task);
  assert.equal(q.status(who).left, 10);
});

test('按北京时间换天', () => {
  let now = Date.parse('2026-12-28T15:59:59Z');
  const q = new Quota(':memory:', { ...CAPS, visitor: 1 }, () => now);
  const who = { visitor: '甲', ip: '1' };
  q.charge(who, task);
  assert.equal(q.charge(who, task), 'visitor');
  now += 1000;
  assert.equal(q.charge(who, task), null);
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
