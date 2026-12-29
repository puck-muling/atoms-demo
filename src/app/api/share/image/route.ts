import { isImageId } from '@/lib/files';
import { validToken } from '@/lib/versions';
import { HttpError } from '@/server/errors';
import { sharedImage } from '@/server/harness';
import { handle, imageResponse, readJson } from '@/server/http';

// 和分享网页一样，凭证放在请求正文里。不让浏览器留存，撤销后就取不到。
export const POST = (req: Request) => handle(req, async () => {
  const { token, image } = await readJson(req, 512);
  if (!validToken(token) || !isImageId(image)) throw new HttpError(404, '链接已撤销或不存在。');
  return imageResponse(sharedImage(token, image), 'no-store');
});
