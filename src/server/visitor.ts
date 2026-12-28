import 'server-only';
import { isIPv6 } from 'node:net';
import type { Who } from './quota.ts';

const NAME = 'sid';
const YEAR = 365 * 86_400;
const FORMAT = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** 只有前面确实有我们自己的反向代理时才打开。代理会覆盖这两个请求头，用户自己带的不算数。 */
const behindProxy = () => process.env.TRUST_PROXY === '1';

/** IPv6 一户通常分到一整段，按前 64 位算同一个网络。 */
export function networkOf(ip: string): string {
  const plain = ip.trim().toLowerCase().replace(/^::ffff:(?=\d+\.)/, '');
  if (!isIPv6(plain)) return plain;
  const [head, tail] = plain.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const full = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

/** 认出访客。第一次来的发一个新编号，编号放在网页脚本读不到的 Cookie 里。 */
export function identify(req: Request): { who: Who; setCookie: string | null } {
  const proxied = behindProxy();
  const ip = proxied ? networkOf(req.headers.get('x-real-ip') || 'unknown') : 'local';
  const sent = req.headers.get('cookie')?.split(';').map((c) => c.trim().split('=')).find(([k]) => k === NAME)?.[1];
  if (sent && FORMAT.test(sent)) return { who: { visitor: sent, ip }, setCookie: null };

  const visitor = crypto.randomUUID();
  const secure = proxied && req.headers.get('x-forwarded-proto') === 'https' ? '; Secure' : '';
  return { who: { visitor, ip }, setCookie: `${NAME}=${visitor}; Path=/; Max-Age=${YEAR}; HttpOnly; SameSite=Lax${secure}` };
}
