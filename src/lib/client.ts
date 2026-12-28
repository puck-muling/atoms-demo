import type { RunView, StreamEvent } from './types';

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
    const body = await res.json().catch(() => null);
    throw new RequestError(res.status, body?.error ?? '服务出错了，稍后再试。');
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
        const event = JSON.parse(row) as StreamEvent;
        if (event.t === 'run') last = event.run;
        on(event);
      }
    }
  } catch {
    throw new RequestError(0, '和服务的连接断了。');
  }
  return last;
}
