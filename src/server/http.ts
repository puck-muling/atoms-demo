import 'server-only';
import { MAX_BODY } from '../lib/limits.ts';
import type { StreamEvent } from '../lib/types.ts';
import { HttpError, logError } from './errors.ts';
import type { Who } from './quota.ts';
import { identify } from './visitor.ts';

function sameSite(req: Request): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.get('host');
  } catch {
    return false;
  }
}

/** 只接受本站页面发来的请求，别的网站和隔离框里的代码都不能借用这些接口花钱或删东西。 */
export function requireSameSite(req: Request): void {
  if (!sameSite(req)) throw new HttpError(403, '请求来源不对。');
}

/** 边收边数，超过就不再收。请求头里写的大小可以造假，只用来提前拒绝。 */
async function readBody(req: Request, max: number): Promise<string> {
  const tooBig = () => new HttpError(413, '发来的内容太大了。');
  if (Number(req.headers.get('content-length')) > max) {
    await req.body?.cancel().catch(() => {});
    throw tooBig();
  }
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString('utf8');
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw tooBig();
    }
    chunks.push(value);
  }
}

export async function readJson(req: Request, max = MAX_BODY): Promise<Record<string, unknown>> {
  requireSameSite(req);
  if (!req.headers.get('content-type')?.startsWith('application/json')) throw new HttpError(415, '请求格式不对。');
  const text = await readBody(req, max);
  try {
    const body = JSON.parse(text);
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
      // 剩下的内容不收了，直接断开。
      if (error.status === 413) res.headers.set('connection', 'close');
    } else {
      logError('api', error);
      res = Response.json({ error: '服务出错了，稍后再试。' }, { status: 500 });
    }
  }
  if (!res.headers.has('cache-control')) res.headers.set('cache-control', 'no-store');
  if (setCookie) res.headers.append('set-cookie', setCookie);
  return res;
}

/** 图片原样给出去，不让浏览器猜成别的类型来执行。 */
export const imageResponse = ({ bytes, mime }: { bytes: Buffer; mime: string }, cache: string) => new Response(new Uint8Array(bytes), {
  headers: {
    'content-type': mime, 'content-length': String(bytes.length), 'cache-control': cache,
    'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox",
  },
});

/** 一行一个 JSON 事件。开始前就失败的，照常返回错误状态码。 */
export async function streamEvents(
  req: Request,
  work: (emit: (event: StreamEvent) => void, signal: AbortSignal) => Promise<void>,
): Promise<Response> {
  const abort = new AbortController();
  if (req.signal.aborted) abort.abort();
  else req.signal.addEventListener('abort', () => abort.abort(), { once: true });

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
    .catch((error) => { if (opened) logError('stream', error); })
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
