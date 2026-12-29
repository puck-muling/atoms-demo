import 'server-only';
import { BASE } from './models.ts';
import { neverSent, type Sent } from './paid.ts';
import { apiKey } from './secrets.ts';

export type Item = { title: string; url: string; date: string; content: string };
export type Found = { items: Item[] };
const WAIT_MS = 20_000;
const COUNT = 6;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const word = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** 网址要给用户点，只收普通网页地址。 */
function webUrl(raw: unknown): string {
  try {
    const url = new URL(word(raw, 1000));
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
  } catch {
    return '';
  }
}

/** DeepSeek 搜索：一次请求算一次。只发搜索词，不带对话和用户存的数据。 */
export async function searchWeb(query: string): Promise<Sent<Found>> {
  const key = apiKey('deepseek');
  if (!key) return { state: 'failed', reason: '没有配置搜索的密钥。' };
  let res: Response;
  let body: unknown;
  try {
    res = await fetch(`${BASE.deepseek()}/v1/tools/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ type: 'text', query, count: COUNT, need_content: false }),
      signal: AbortSignal.timeout(WAIT_MS),
    });
    body = await res.json();
  } catch (error) {
    return neverSent(error) ? { state: 'failed', reason: '连不上搜索服务。' } : { state: 'unknown', reason: '搜索没有拿到结果，不会自动重发。' };
  }
  if (!res.ok) {
    const reason = res.status === 402 ? '搜索的余额不足。' : res.status === 429 ? '搜索太频繁，被限流。' : '搜索服务出错。';
    return res.status < 500 || res.status === 503 ? { state: 'failed', reason } : { state: 'unknown', reason: '搜索结果不明，不会自动重发。' };
  }
  if (!isRecord(body) || !Array.isArray(body.results)) return { state: 'unknown', reason: '搜索返回的格式不对。' };
  const items = body.results.flatMap((r: unknown): Item[] => {
    if (!isRecord(r)) return [];
    const url = webUrl(r.url);
    const title = word(r.title, 200) || word(r.site_name, 80);
    const content = word(r.summary, 1200) || word(r.snippet, 400);
    return url && title && content ? [{ title, url, content, date: word(r.date, 10) }] : [];
  });
  return { state: 'ok', result: { items } };
}
