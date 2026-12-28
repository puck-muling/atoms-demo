import 'server-only';
import type { ModelId } from '../lib/types.ts';
import type { Message } from './prompts.ts';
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
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}
/** 用户关掉页面或刷新，主动停下，不算模型失败。 */
export class Cancelled extends Error {}

export type ChatResult = { text: string; usage: { input: number; output: number } };

export async function streamChat(
  model: ModelId,
  messages: Message[],
  on: { delta?: (text: string) => void; thinking?: () => void },
  signal: AbortSignal,
  limits: Limits = SPECS[model].limits,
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
    if (!text) clearTimeout(first);
    // 普通模式只有正文才算有进展；思考模式任何返回都算。
    touch();
    text += piece;
    on.delta?.(piece);
  };

  const readOpenAI = (d: any) => {
    const code = d.base_resp?.status_code;
    if (code) throw new ModelError(minimaxReason(code));
    if (d.error) throw new ModelError('服务返回错误');
    const choice = d.choices?.[0];
    if (choice?.delta?.reasoning_content) on.thinking?.();
    push(choice?.delta?.content ?? '');
    if (choice?.finish_reason) finish = choice.finish_reason;
    if (d.usage) {
      usage.input = d.usage.prompt_tokens ?? usage.input;
      usage.output = d.usage.completion_tokens ?? usage.output;
    }
  };
  const readAnthropic = (d: any) => {
    touch();
    if (d.type === 'error') throw new ModelError('服务返回错误');
    if (d.type === 'content_block_delta' && d.delta?.type === 'text_delta') push(d.delta.text ?? '');
    else on.thinking?.();
    const u = d.type === 'message_start' ? d.message?.usage : d.usage;
    if (u) {
      usage.input = Math.max(usage.input, u.input_tokens ?? 0);
      usage.output = Math.max(usage.output, u.output_tokens ?? 0);
    }
    if (d.type === 'message_delta' && d.delta?.stop_reason) finish = d.delta.stop_reason;
  };
  const read = spec.protocol === 'openai' ? readOpenAI : readAnthropic;

  try {
    const system = messages.find((m) => m.role === 'system')!.content;
    const rest = messages.filter((m) => m.role !== 'system');
    const res = await fetch(spec.url(), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}`, ...spec.headers },
      body: JSON.stringify({
        ...spec.body,
        stream: true,
        ...(spec.protocol === 'openai' ? { messages } : { system, messages: rest }),
      }),
      signal: abort.signal,
    });
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      throw new ModelError(httpReason(res.status));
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
    throw new ModelError(text ? '输出中途断开' : '连接不上');
  } finally {
    clearTimeout(total);
    clearTimeout(first);
    clearTimeout(idle);
    signal.removeEventListener('abort', onCancel);
    abort.abort();
  }

  if (finish === 'length' || finish === 'max_tokens') throw new ModelError('写得太长，被截断了');
  if (!finish) throw new ModelError('输出中途断开');
  if (!text.trim()) throw new ModelError('没有返回内容');
  return { text, usage };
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
  return `服务出错（${status}）`;
}

function minimaxReason(code: number): string {
  if (code === 1004 || code === 2049) return '密钥无效';
  if (code === 1008) return '余额不足';
  if (code === 1002 || code === 1039 || code === 2056) return '请求太多，被限流';
  return `服务出错（${code}）`;
}
