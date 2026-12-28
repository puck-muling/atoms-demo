import 'server-only';
import type { StreamEvent } from '../lib/types.ts';
import { HttpError } from './harness.ts';
import type { Who } from './quota.ts';
import { identify } from './visitor.ts';

/** 只接受本站页面发来的 JSON 请求，别的网站和隔离框里的代码都不能借用这些接口花钱。 */
export async function readJson(req: Request): Promise<Record<string, unknown>> {
  const origin = req.headers.get('origin');
  if (origin && (origin === 'null' || new URL(origin).host !== req.headers.get('host'))) {
    throw new HttpError(403, '请求来源不对。');
  }
  if (!req.headers.get('content-type')?.startsWith('application/json')) throw new HttpError(415, '请求格式不对。');
  try {
    const body = await req.json();
    if (body && typeof body === 'object') return body;
  } catch {}
  throw new HttpError(400, '请求格式不对。');
}

/** 所有接口的入口：先认出访客，再做事，最后统一处理错误和发编号。 */
export async function handle(req: Request, work: (who: Who) => Promise<Response>): Promise<Response> {
  const { who, setCookie } = identify(req);
  let res: Response;
  try {
    res = await work(who);
  } catch (error) {
    if (error instanceof HttpError) {
      res = Response.json({ error: error.message }, { status: error.status });
    } else {
      console.error('[api]', error);
      res = Response.json({ error: '服务出错了，稍后再试。' }, { status: 500 });
    }
  }
  if (!res.headers.has('cache-control')) res.headers.set('cache-control', 'no-store');
  if (setCookie) res.headers.append('set-cookie', setCookie);
  return res;
}

/** 一行一个 JSON 事件。开始前就失败的，照常返回错误状态码。 */
export async function streamEvents(
  req: Request,
  work: (emit: (event: StreamEvent) => void, signal: AbortSignal) => Promise<void>,
): Promise<Response> {
  const abort = new AbortController();
  req.signal.addEventListener('abort', () => abort.abort(), { once: true });

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>(undefined, undefined, { highWaterMark: 1024 });
  const writer = writable.getWriter();
  writer.closed.catch(() => abort.abort());
  const encoder = new TextEncoder();

  let started!: () => void;
  const first = new Promise<void>((resolve) => { started = resolve; });
  const job = work((event) => {
    writer.write(encoder.encode(JSON.stringify(event) + '\n')).catch(() => abort.abort());
    started();
  }, abort.signal);
  let opened = false;
  job
    .catch((error) => { if (opened) console.error('[stream]', error); })
    .finally(() => writer.close().catch(() => {}));
  // 第一个事件之前就出错，会从这里抛出去，变成普通的错误回复。
  await Promise.race([first, job]);
  opened = true;

  return new Response(readable, {
    headers: {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
    },
  });
}
