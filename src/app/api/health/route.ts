import { quota } from '@/server/quota';

export const dynamic = 'force-dynamic';

/** 给部署用：能回答就说明服务和次数记录都正常，version 用来确认换上了哪一版。 */
export function GET() {
  try {
    quota().status({ visitor: 'health', ip: 'health' });
    return Response.json({ ok: true, version: process.env.APP_VERSION ?? 'dev' }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    console.error('[health]', error);
    return Response.json({ ok: false }, { status: 503 });
  }
}
