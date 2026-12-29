import 'server-only';
import type { ModelId } from '../lib/types.ts';
import { parseArgs, toAnthropic, toOpenAI, toolsAnthropic, toolsOpenAI, type Block, type Message, type Native, type ToolCall, type ToolSpec } from './protocol.ts';
import { apiKey, type Provider } from './secrets.ts';

export type Limits = {
  /** 多久没有第一段正文算失败；null 表示不单独限制（思考模型用）。 */
  firstMs: number | null;
  /** 停顿多久算失败。 */
  idleMs: number;
  /** 整步最多多久。 */
  totalMs: number;
};

type Spec = {
  provider: Provider;
  url: () => string;
  protocol: 'openai' | 'anthropic';
  headers?: Record<string, string>;
  body: Record<string, unknown>;
  limits: Limits;
};

const minimax = () => process.env.MINIMAX_BASE_URL || 'https://api.minimax.cn';
const deepseek = () => process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
export const BASE = { minimax, deepseek };
const QUICK: Limits = { firstMs: 15_000, idleMs: 20_000, totalMs: 120_000 };
const MAX_TOKENS = 32_768;

const SPECS: Record<ModelId, Spec> = {
  'minimax-m3': {
    provider: 'minimax',
    url: () => `${minimax()}/v1/chat/completions`,
    protocol: 'openai',
    body: { model: 'MiniMax-M3', thinking: { type: 'disabled' }, max_tokens: MAX_TOKENS, stream_options: { include_usage: true } },
    limits: QUICK,
  },
  'minimax-m4': {
    provider: 'minimax',
    url: () => `${minimax()}/anthropic/v1/messages`,
    protocol: 'anthropic',
    headers: { 'anthropic-version': '2023-06-01' },
    body: { model: 'MiniMax-M4', thinking: { type: 'adaptive' }, output_config: { effort: 'low' }, max_tokens: MAX_TOKENS * 2 },
    limits: { firstMs: null, idleMs: 30_000, totalMs: 480_000 },
  },
  'deepseek-flash': {
    provider: 'deepseek',
    url: () => `${deepseek()}/chat/completions`,
    protocol: 'openai',
    body: { model: 'deepseek-flash', thinking: { type: 'disabled' }, max_tokens: MAX_TOKENS, stream_options: { include_usage: true } },
    limits: QUICK,
  },
};

/** reason 是给用户看的一句话，不带服务商返回的原文。 */
export class ModelError extends Error {
  readonly reason: string;
  /** 服务太忙、明确没有受理。等一会儿用同一个模型再试就行。 */
  readonly busy: boolean;
  constructor(reason: string, busy = false) {
    super(reason);
    this.reason = reason;
    this.busy = busy;
  }
}
/** 用户关掉页面或刷新，主动停下，不算模型失败。 */
export class Cancelled extends Error {}

export type ChatResult = { text: string; calls: ToolCall[]; native?: Native; usage: { input: number; output: number } };
export type ChatEvents = {
  delta?: (text: string) => void;
  thinking?: () => void;
  /** 工具参数又写了一段。index 是这一轮里的第几个，args 是到现在为止的全部。 */
  call?: (index: number, name: string, args: string) => void;
};

const ID = /^[\w-]{1,128}$/;

export async function streamChat(
  model: ModelId,
  messages: Message[],
  on: ChatEvents,
  signal: AbortSignal,
  limits: Limits = SPECS[model].limits,
  tools: ToolSpec[] = [],
): Promise<ChatResult> {
  const spec = SPECS[model];
  const key = apiKey(spec.provider);
  if (!key) throw new ModelError('没有配置密钥');
  if (signal.aborted) throw new Cancelled();

  const abort = new AbortController();
  let failure: Error | null = null;
  const stop = (error: Error) => {
    failure ??= error;
    abort.abort();
  };
  const onCancel = () => stop(new Cancelled());
  signal.addEventListener('abort', onCancel, { once: true });

  const sec = (ms: number) => Math.round(ms / 1000);
  const total = setTimeout(() => stop(new ModelError(`超过 ${sec(limits.totalMs)} 秒还没做完`)), limits.totalMs);
  const first = limits.firstMs === null
    ? undefined
    : setTimeout(() => stop(new ModelError(`${sec(limits.firstMs!)} 秒没有开始输出`)), limits.firstMs);
  let idle: ReturnType<typeof setTimeout> | undefined;
  const touch = () => {
    clearTimeout(idle);
    idle = setTimeout(() => stop(new ModelError(`停顿超过 ${sec(limits.idleMs)} 秒`)), limits.idleMs);
  };
  touch();

  let text = '';
  let finish = '';
  const usage = { input: 0, output: 0 };
  const push = (piece: string) => {
    if (!piece) return;
    clearTimeout(first);
    // 普通模式只有正文才算有进展；思考模式任何返回都算。
    touch();
    text += piece;
    on.delta?.(piece);
  };

  const calls: ToolCall[] = [];
  const blocks: (Block | undefined)[] = [];
  /** 工具调用也算有进展：只调工具、不说话，是正常的回复。 */
  const pushCall = (index: number, piece: { id?: unknown; name?: unknown; args?: unknown }) => {
    if (!Number.isSafeInteger(index) || index < 0 || index > 63) throw new ModelError('返回的格式不对');
    clearTimeout(first);
    touch();
    const call = (calls[index] ??= { id: '', name: '', args: '' });
    if (typeof piece.id === 'string' && piece.id) call.id = piece.id;
    if (typeof piece.name === 'string' && !call.name) call.name = piece.name;
    if (typeof piece.args === 'string') call.args += piece.args;
    on.call?.(index, call.name, call.args);
  };

  const readOpenAI = (d: any) => {
    const code = d.base_resp?.status_code;
    if (code) throw new ModelError(minimaxReason(code), BUSY_CODES.has(code));
    if (d.error) throw new ModelError('服务返回错误');
    const choice = d.choices?.[0];
    if (choice?.delta?.reasoning_content) on.thinking?.();
    push(choice?.delta?.content ?? '');
    for (const c of choice?.delta?.tool_calls ?? []) {
      pushCall(c.index ?? Math.max(0, calls.length - 1), { id: c.id, name: c.function?.name, args: c.function?.arguments });
    }
    if (choice?.finish_reason) finish = choice.finish_reason;
    if (d.usage) {
      usage.input = d.usage.prompt_tokens ?? usage.input;
      usage.output = d.usage.completion_tokens ?? usage.output;
    }
  };
  /** 内容块的序号对应第几个工具调用。 */
  const slots: Record<number, number> = {};
  const readAnthropic = (d: any) => {
    touch();
    if (d.type === 'error') throw new ModelError('服务返回错误');
    if (d.type === 'content_block_start') {
      const b = d.content_block;
      if (b?.type === 'thinking') blocks[d.index] = { type: 'thinking', thinking: b.thinking ?? '', signature: b.signature ?? '' };
      if (b?.type === 'text') blocks[d.index] = { type: 'text', text: '' };
      if (b?.type === 'tool_use') {
        blocks[d.index] = { type: 'tool_use', id: '', name: '', input: {} };
        slots[d.index] = calls.length;
        pushCall(calls.length, { id: b.id, name: b.name });
      }
    }
    const block = blocks[d.index];
    if (d.type === 'content_block_delta' && d.delta?.type === 'text_delta') {
      if (block?.type === 'text') block.text += d.delta.text ?? '';
      push(d.delta.text ?? '');
    } else if (d.type === 'content_block_delta' && d.delta?.type === 'input_json_delta') {
      if (slots[d.index] !== undefined) pushCall(slots[d.index], { args: d.delta.partial_json });
    } else {
      if (block?.type === 'thinking') {
        block.thinking += d.delta?.thinking ?? '';
        block.signature += d.delta?.signature ?? '';
      }
      on.thinking?.();
    }
    const u = d.type === 'message_start' ? d.message?.usage : d.usage;
    if (u) {
      usage.input = Math.max(usage.input, u.input_tokens ?? 0);
      usage.output = Math.max(usage.output, u.output_tokens ?? 0);
    }
    if (d.type === 'message_delta' && d.delta?.stop_reason) finish = d.delta.stop_reason;
  };
  const read = spec.protocol === 'openai' ? readOpenAI : readAnthropic;

  try {
    const res = await fetch(spec.url(), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}`, ...spec.headers },
      body: JSON.stringify({
        ...spec.body,
        stream: true,
        ...(spec.protocol === 'openai' ? { messages: toOpenAI(messages) } : toAnthropic(messages, model)),
        ...(tools.length && { tools: spec.protocol === 'openai' ? toolsOpenAI(tools) : toolsAnthropic(tools) }),
      }),
      signal: abort.signal,
    });
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      throw new ModelError(httpReason(res.status), res.status === 429 || res.status === 529 || res.status === 503);
    }

    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      let cut: number;
      while ((cut = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, cut).trim();
        buffer = buffer.slice(cut + 1);
        // 有的服务出错时不走事件流，直接回一段 JSON。
        const payload = line.startsWith('data:') ? line.slice(5).trim() : line.startsWith('{') ? line : '';
        if (payload && payload !== '[DONE]') read(parse(payload));
      }
    }
    if (buffer.trim().startsWith('{')) read(parse(buffer.trim()));
  } catch (error) {
    if (failure) throw failure;
    if (error instanceof ModelError) throw error;
    throw new ModelError(text || calls.length ? '输出中途断开' : '连接不上');
  } finally {
    clearTimeout(total);
    clearTimeout(first);
    clearTimeout(idle);
    signal.removeEventListener('abort', onCancel);
    abort.abort();
  }

  if (finish === 'length' || finish === 'max_tokens') throw new ModelError('写得太长，被截断了');
  if (!finish) throw new ModelError('输出中途断开');
  const asked = calls.filter(Boolean);
  if (!text.trim() && !asked.length) throw new ModelError('没有返回内容');
  if (asked.some((c) => !c.name)) throw new ModelError('返回的格式不对');
  // 编号缺了、重了或格式不对就补一个，后面还结果时要一一对应。
  const seen = new Set<string>();
  for (const call of asked) {
    if (!ID.test(call.id) || seen.has(call.id)) call.id = `call_${crypto.randomUUID().replaceAll('-', '')}`;
    seen.add(call.id);
  }
  if (spec.protocol === 'openai') return { text, calls: asked, usage };
  let n = 0;
  const kept = blocks.filter((b): b is Block => !!b && !(b.type === 'text' && !b.text)).map((b): Block => {
    if (b.type !== 'tool_use') return b;
    const call = asked[n++];
    return { ...b, id: call.id, name: call.name, input: parseArgs(call.args) ?? {} };
  });
  return { text, calls: asked, native: { model, blocks: kept }, usage };
}

function parse(payload: string): any {
  try {
    return JSON.parse(payload);
  } catch {
    throw new ModelError('返回的格式不对');
  }
}

function httpReason(status: number): string {
  if (status === 401 || status === 403) return '密钥无效';
  if (status === 402) return '余额不足';
  if (status === 429) return '请求太多，被限流';
  if (status === 529 || status === 503) return '服务太忙';
  return `服务出错（${status}）`;
}

/** 明确没有受理、等一会儿就能再试的错误码。套餐用完（2056）不在里面。 */
const BUSY_CODES = new Set([1002, 1039, 1041, 2045, 2046, 2047, 2062, 2064]);

function minimaxReason(code: number): string {
  if (code === 1004 || code === 2049) return '密钥无效';
  if (code === 1008) return '余额不足';
  if (code === 2064) return '服务太忙';
  if (code === 2056 || BUSY_CODES.has(code)) return '请求太多，被限流';
  return `服务出错（${code}）`;
}
