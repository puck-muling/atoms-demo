import { validToken } from '@/lib/versions';
import { HttpError } from '@/server/errors';
import { handle, readJson } from '@/server/http';
import { store } from '@/server/store';

// 链接凭证放在片段里，由页面通过请求正文提交，不放进访问日志或 Referer。
export const POST = (req: Request) => handle(req, async () => {
  const { token } = await readJson(req, 256);
  const snapshot = validToken(token) && store().sharedVersion(token);
  if (!snapshot) throw new HttpError(404, '链接已撤销或不存在。');
  return Response.json(snapshot);
});
