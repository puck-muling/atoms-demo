import 'server-only';
import { isImageId } from '../lib/files.ts';
import { MAX_IMAGE_BYTES, MAX_RUN_IMAGES } from '../lib/limits.ts';
import type { Picture } from '../lib/types.ts';
import { checkImage, removeImage, writeImage } from './images.ts';
import { BASE } from './models.ts';
import { neverSent, pay, type Paid, type Sent } from './paid.ts';
import { apiKey } from './secrets.ts';
import { store, type Run } from './store.ts';

/** 服务端最长 600 秒。断开也会继续生成和计费，所以这里要等够。 */
const WAIT_MS = 600_000;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const REASONS: Record<number, string> = {
  401: '生图的密钥无效。', 402: '生图的余额或套餐额度不足。', 422: '画面没有通过内容安全检查，换个说法再试。',
  429: '生图请求太多，被限流。', 503: '生图服务太忙。', 529: '生图服务太忙。',
};

async function draw(picture: Picture, keep: (bytes: Buffer) => string | null): Promise<Sent<string>> {
  const key = apiKey('minimax');
  if (!key) return { state: 'failed', reason: '没有配置生图的密钥。' };
  let res: Response;
  let body: unknown;
  try {
    res = await fetch(`${BASE.minimax()}/v1/images/generations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: 'MiniMax-H3-Image', prompt: picture.prompt, aspect_ratio: picture.ratio, area: '1K', n: 1,
        output_format: 'jpeg', output_compression: 88, response_format: 'b64_json', aigc_watermark: false,
      }),
      signal: AbortSignal.timeout(WAIT_MS),
    });
    body = await res.json();
  } catch (error) {
    return neverSent(error) ? { state: 'failed', reason: '连不上生图服务。' } : { state: 'unknown', reason: '生图没有拿到结果，可能已经画了，不会自动重发。' };
  }
  const item = isRecord(body) && Array.isArray(body.data) ? body.data[0] : null;
  const usage = isRecord(body) && isRecord(body.usage) ? body.usage.generated_images : undefined;
  if (res.ok && isRecord(item) && typeof item.b64_json === 'string') {
    if (item.b64_json.length > MAX_IMAGE_BYTES * 1.4) return { state: 'unknown', reason: '生成的图片太大，没有保存。' };
    const id = keep(Buffer.from(item.b64_json, 'base64'));
    return id ? { state: 'ok', result: id } : { state: 'unknown', reason: '生成的图片格式不对，没有保存。' };
  }
  if (isRecord(item) && isRecord(item.error)) {
    const safety = ['1026', '1027'].includes(String(item.error.code));
    return { state: 'failed', reason: safety ? REASONS[422] : '这张图没有画成。' };
  }
  if (REASONS[res.status] || (res.status >= 400 && res.status < 500)) return { state: 'failed', reason: REASONS[res.status] ?? '生图的要求没有被接受。' };
  return usage === 0 ? { state: 'failed', reason: '这张图没有画成。' } : { state: 'unknown', reason: '生图结果不明，不会自动重发。' };
}

/** 画一张图，存进服务器数据目录，返回图片编号。同一次任务里同一个路径只画一次。 */
export function paint(run: Run, picture: Picture, charge: () => string | null): Promise<Paid<string>> {
  return pay<string>({
    run, kind: 'image', request: picture.path, max: MAX_RUN_IMAGES, charge,
    read: (raw) => { const id: unknown = JSON.parse(raw); return isImageId(id) && store().getImage(id) ? id : null; },
    send: () => draw(picture, (bytes) => {
      const checked = checkImage(bytes);
      if (!checked) return null;
      const id = writeImage(bytes, checked);
      try {
        store().addImage({
          id, projectId: run.projectId, path: picture.path, prompt: picture.prompt, mime: checked.mime,
          width: checked.width, height: checked.height, bytes: bytes.length, at: Date.now(),
        });
      } catch (error) {
        // 等图的时候项目被删了。
        removeImage(id);
        throw error;
      }
      return id;
    }),
  });
}

/** 这次任务（含重试之前）已经画好的图，不用再画。 */
export function painted(run: Run): Record<string, string> {
  return Object.fromEntries(store().chargesOf(run.root, 'image').flatMap((c) => {
    const id: unknown = c.state === 'ok' && c.result ? JSON.parse(c.result) : null;
    return isImageId(id) && store().getImage(id) ? [[c.request, id]] : [];
  }));
}
