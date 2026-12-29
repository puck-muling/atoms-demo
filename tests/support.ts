// 单元测试用的假服务：能按剧本回工具调用，也能扮演生图和搜索。不花钱。
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import type { ModeId, StreamEvent } from '../src/lib/types.ts';
import { createProject, finishTrial, runCode, runPlan, runRepair } from '../src/server/harness.ts';
import { Quota } from '../src/server/quota.ts';
import { store, Store } from '../src/server/store.ts';
import { patience } from '../src/server/talk.ts';

patience.ms = [5, 5];

export type Reply = { text?: string; calls?: { name: string; args: object | string; id?: string }[]; status?: number; cut?: boolean; wait?: number };
export type Asked = { model: string; planning: boolean; repairing: boolean; system: string; user: string; body: any; turn: number };
export type Script = {
  chat?: (asked: Asked) => Reply;
  image?: (body: any, res: ServerResponse) => void | Promise<void>;
  search?: (body: any, res: ServerResponse) => void | Promise<void>;
};

const crc = (b: Buffer) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return ~c >>> 0; };
/** 一张真的能打开的 PNG。 */
export function png(width = 32, height = 18): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length); sum.writeUInt32BE(crc(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.alloc((width * 3 + 1) * height, 200))), chunk('IEND', Buffer.alloc(0))]);
}
export const drawn = (_body: unknown, res: ServerResponse) => {
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ b64_json: png().toString('base64'), size: '32x18' }], usage: { generated_images: 1 } }));
};
export const json = (res: ServerResponse, status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body)); };
export const PLAN = { kind: 'build', reply: '', request: '做个计数器', title: '计数器', features: ['加一', '显示数字', '自动保存'], dropped: [] };

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function answer(req: IncomingMessage, res: ServerResponse, script: Script, seen: Asked[]) {
  let raw = '';
  for await (const c of req) raw += c;
  const body = JSON.parse(raw);
  if (req.url === '/v1/images/generations') return void await (script.image ?? drawn)(body, res);
  if (req.url === '/v1/tools/search') return void await (script.search ?? ((_b, r) => json(r, 200, { results: [] })))(body, res);
  const anthropic = req.url!.startsWith('/anthropic');
  const system: string = anthropic ? body.system : body.messages[0].content;
  const rest = anthropic ? body.messages : body.messages.slice(1);
  const user: string = rest[0].content;
  const asked: Asked = {
    model: body.model, system, user, body, planning: system.includes('产品规划师'), repairing: user.includes('【试运行问题】'),
    turn: rest.filter((m: any) => m.role === 'assistant').length,
  };
  seen.push(asked);
  const reply = script.chat?.(asked) ?? { text: '好' };
  if (reply.wait) await pause(reply.wait);
  if (reply.status) return json(res, reply.status, {});
  // 和真的一样：开着思考又带工具时，之前哪一轮的思考没带回来就拒收。
  const thinks = !anthropic && body.thinking?.type === 'enabled';
  if (thinks && body.tools && rest.some((m: any) => m.role === 'assistant' && typeof m.reasoning_content !== 'string')) return json(res, 400, {});
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (o: object) => res.write(`data: ${JSON.stringify(o)}\n\n`);
  const calls = (reply.calls ?? []).map((c, i) => ({ id: c.id ?? `call_${seen.length}_${i}`, name: c.name, args: typeof c.args === 'string' ? c.args : JSON.stringify(c.args) }));
  const pieces = (s: string) => s.match(/[\s\S]{1,37}/g) ?? [];
  if (anthropic) {
    let index = 0;
    send({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '' } });
    send({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: '想' } });
    send({ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'sig' } });
    if (reply.text) {
      send({ type: 'content_block_start', index: ++index, content_block: { type: 'text', text: '' } });
      send({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: reply.text } });
    }
    for (const c of calls) {
      send({ type: 'content_block_start', index: ++index, content_block: { type: 'tool_use', id: c.id, name: c.name, input: {} } });
      pieces(c.args).forEach((p) => send({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: p } }));
    }
    send({ type: 'message_delta', delta: { stop_reason: calls.length ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 3 } });
  } else {
    if (thinks) ['想', '一想'].forEach((s) => send({ choices: [{ delta: { reasoning_content: s } }] }));
    if (reply.text) send({ choices: [{ delta: { content: reply.text } }] });
    calls.forEach((c, index) => {
      send({ choices: [{ delta: { tool_calls: [{ index, id: c.id, type: 'function', function: { name: c.name, arguments: '' } }] } }] });
      pieces(c.args).forEach((p) => send({ choices: [{ delta: { tool_calls: [{ index, function: { arguments: p } }] } }] }));
    });
    if (reply.cut) { await pause(30); return void res.destroy(); }
    send({ choices: [{ delta: {}, finish_reason: calls.length ? 'tool_calls' : 'stop' }] });
    send({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 5 }, base_resp: { status_code: 0 } });
    res.write('data: [DONE]\n\n');
  }
  res.end();
}

const holder = globalThis as unknown as { __store?: Store; __quota?: Quota };
export const reset = () => {
  holder.__store?.close(); delete holder.__store;
  holder.__quota?.close(); delete holder.__quota;
};

export type World = ReturnType<typeof makeWorld>;
let people = 0;
function makeWorld(dir: string, seen: Asked[]) {
  const who = { visitor: `访客 ${++people}`, ip: `10.1.0.${people}` };
  const events: StreamEvent[] = [];
  const emit = (e: StreamEvent) => { events.push(e); };
  const live = () => new AbortController().signal;
  const world = {
    dir, seen, who, events,
    run: (id: string) => store().getRun(id)!,
    steps: (id: string) => store().stepsOf(id).map((s) => `${s.kind}:${s.state}${s.target ? `:${s.target}` : ''}`),
    /** 提一句要求，做到规划和写代码结束。 */
    async say(prompt: string, project?: string, more: { mode?: ModeId; retryOf?: string; signal?: AbortSignal } = {}) {
      const mode = more.mode ?? 'fast';
      const pid = project ?? createProject(prompt, mode, who);
      const runId = project ? crypto.randomUUID() : store().listRuns(pid)[0].id;
      await runPlan(pid, who, { runId, mode, prompt, retryOf: more.retryOf }, emit, live());
      if (store().getRun(runId)?.stage === 'planned') await runCode(pid, who, runId, emit, more.signal ?? live());
      return { pid, runId };
    },
    repair: (pid: string, runId: string) => runRepair(pid, who, runId, emit, live()),
    trial: (pid: string, runId: string, error?: string) => finishTrial(pid, who, runId, store().getRun(runId)?.candidate ?? { id: '', round: 0, fingerprint: '' },
      error ? { ok: false, kind: 'runtime', error } : { ok: true }),
    async make(prompt: string, project?: string) {
      const { pid, runId } = await world.say(prompt, project);
      return { pid, runId, view: world.trial(pid, runId) };
    },
  };
  return world;
}

export async function withWorld(script: Script, work: (w: World) => Promise<void>, env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shunshou-world-'));
  const seen: Asked[] = [];
  const server = createServer((req, res) => { void answer(req, res, script, seen).catch(() => res.destroy()); }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const set = { DATA_DIR: dir, MINIMAX_BASE_URL: url, DEEPSEEK_BASE_URL: url, MINIMAX_API_KEY: 'test', DEEPSEEK_API_KEY: 'test', ...env };
  const before = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  const log = console.log;
  reset();
  Object.assign(process.env, set);
  console.log = () => {};
  try {
    await work(makeWorld(dir, seen));
  } finally {
    console.log = log;
    reset();
    Object.entries(before).forEach(([k, v]) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; });
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
