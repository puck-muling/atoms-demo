import { logError } from '@/server/errors';
import { quota } from '@/server/quota';
import { store } from '@/server/store';

export const dynamic = 'force-dynamic';

/** 给部署用：能回答就说明服务和两个数据库都正常，version 用来确认换上了哪一版。 */
export function GET() {
  try {
    quota().status({ visitor: 'health', ip: 'health' });
    store().countProjects();
    return Response.json({ ok: true, version: process.env.APP_VERSION ?? 'dev' }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    logError('health', error);
    return Response.json({ ok: false }, { status: 503 });
  }
}
