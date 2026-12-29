import { readTree } from './files.ts';
import { isStep } from './steps.ts';
import {
  MODE_IDS,
  MODEL_IDS,
  RUN_STAGES,
  STEP_IDS,
  type Kind,
  type ModeId,
  type ModelId,
  type ModelUse,
  type RunStage,
  type RunView,
  type StepId,
  type StreamEvent,
} from './types.ts';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isModeId = (v: unknown): v is ModeId => typeof v === 'string' && (MODE_IDS as readonly string[]).includes(v);
const isModelId = (v: unknown): v is ModelId => typeof v === 'string' && (MODEL_IDS as readonly string[]).includes(v);
const isRunStage = (v: unknown): v is RunStage => typeof v === 'string' && (RUN_STAGES as readonly string[]).includes(v);
const isStepId = (v: unknown): v is StepId => typeof v === 'string' && (STEP_IDS as readonly string[]).includes(v);
const isKind = (v: unknown): v is Kind => v === 'answer' || v === 'ask' || v === 'build' || v === 'image';


function isModelUse(v: unknown): v is ModelUse {
  if (!isRecord(v) || !isModelId(v.model)) return false;
  if (v.fallback === null) return true;
  return isRecord(v.fallback) && isModelId(v.fallback.from) && typeof v.fallback.reason === 'string';
}

function isRunView(v: unknown): v is RunView {
  return isRecord(v)
    && typeof v.id === 'string'
    && typeof v.prompt === 'string'
    && isModeId(v.mode)
    && isRunStage(v.stage)
    && (v.kind === null || isKind(v.kind))
    && typeof v.reply === 'string'
    && Array.isArray(v.suggestions)
    && typeof v.baseVersion === 'number'
    && (v.retryOf === null || typeof v.retryOf === 'string')
    && typeof v.retriesLeft === 'number'
    && Array.isArray(v.steps) && v.steps.every(isStep);
}

/** 解析并校验服务端推送的单行 NDJSON 事件，跳过空行，拒绝格式异常的数据。 */
export function parseStreamEvent(row: string): StreamEvent | null {
  if (!row.trim()) return null;
  const parsed: unknown = JSON.parse(row);
  if (!isRecord(parsed) || typeof parsed.t !== 'string') throw new Error('流式事件格式不对');
  switch (parsed.t) {
    case 'thinking':
      return { t: 'thinking' };
    case 'delta':
      if (typeof parsed.text !== 'string') throw new Error('流式文本事件缺少正文');
      return { t: 'delta', text: parsed.text };
    case 'step':
      if (!isStep(parsed.step)) throw new Error('步骤事件格式不对');
      return { t: 'step', step: parsed.step };
    case 'file':
      if (typeof parsed.step !== 'number' || typeof parsed.path !== 'string' || typeof parsed.at !== 'number' || typeof parsed.text !== 'string') {
        throw new Error('文件事件格式不对');
      }
      return { t: 'file', step: parsed.step, path: parsed.path, at: parsed.at, text: parsed.text };
    case 'candidate': {
      const c = parsed.candidate;
      const files = isRecord(c) ? readTree(c.files) : null;
      if (!isRecord(c) || !files || typeof c.id !== 'string' || typeof c.fingerprint !== 'string' || typeof c.round !== 'number' || typeof c.html !== 'string') {
        throw new Error('流式成品事件格式不对');
      }
      return { t: 'candidate', candidate: { id: c.id, round: c.round, fingerprint: c.fingerprint, html: c.html, files } };
    }
    case 'model':
      if (!isStepId(parsed.step) || !isModelUse(parsed.use)) throw new Error('模型事件格式不对');
      return { t: 'model', step: parsed.step, use: parsed.use };
    case 'run':
      if (!isRunView(parsed.run)) throw new Error('任务状态事件格式不对');
      return { t: 'run', run: parsed.run };
    default:
      throw new Error(`未知流式事件类型: ${parsed.t}`);
  }
}

export class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request(url: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new RequestError(0, '连不上服务，确认它还在运行，再试一次。');
  }
  if (!res.ok) {
    const body: unknown = await res.json().catch(() => null);
    const message = isRecord(body) && typeof body.error === 'string' ? body.error : '服务出错了，稍后再试。';
    throw new RequestError(res.status, message);
  }
  return res;
}

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export const get = async <T>(url: string): Promise<T> => (await request(url)).json();
export const post = async <T>(url: string, body: unknown): Promise<T> => (await request(url, json(body))).json();

export const remove = async (url: string): Promise<void> => { await request(url, { method: 'DELETE' }); };

/** 逐行读事件，返回这一步结束时的任务状态。 */
export async function stream(url: string, body: unknown, on: (event: StreamEvent) => void): Promise<RunView | null> {
  const res = await request(url, json(body));
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let last: RunView | null = null;
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += value;
      const rows = buffer.split('\n');
      buffer = rows.pop()!;
      for (const row of rows) {
        const event = parseStreamEvent(row);
        if (!event) continue;
        if (event.t === 'run') last = event.run;
        on(event);
      }
    }
  } catch {
    throw new RequestError(0, '和服务的连接断了。');
  }
  return last;
}
