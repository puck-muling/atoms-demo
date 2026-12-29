import { MAX_REPLY, MAX_RUN_IMAGES } from '../lib/limits.ts';
import { isImagePath } from '../lib/files.ts';
import { RATIOS, type Picture, type Verdict } from '../lib/types.ts';

export class PlanError extends Error {}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const list = (v: unknown, max: number) =>
  Array.isArray(v) ? [...new Set(v.map((x) => text(x, max)).filter(Boolean))] : [];

/** 超出字数时，在最后一个完整的句子处收住。 */
export function within(raw: unknown, max: number): string {
  const full = typeof raw === 'string' ? raw.trim() : '';
  if (full.length <= max) return full;
  const cut = full.slice(0, max);
  const end = Math.max(...['。', '！', '？', '\n', '；'].map((c) => cut.lastIndexOf(c)));
  return end > max / 2 ? cut.slice(0, end + 1).trim() : `${cut.slice(0, max - 1)}…`;
}

/** 模型有时会在字符串里直接换行，按标准这不是合法的 JSON，先替它转义。 */
const escapeNewlines = (body: string) =>
  body.replace(/"(?:[^"\\]|\\[\s\S])*"/g, (s) => s.replace(/\n/g, '\\n').replace(/\r/g, '').replace(/\t/g, '\\t'));

function parseObject(raw: string): Record<string, unknown> {
  const body = raw.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const json = body.slice(body.indexOf('{'), body.lastIndexOf('}') + 1);
  for (const candidate of [json, escapeNewlines(json)]) {
    try {
      const data = JSON.parse(candidate);
      if (data && typeof data === 'object') return data;
    } catch {}
  }
  throw new PlanError('规划结果的格式不对');
}

/** 明摆着只是要图，又没提会变的事：不给搜索工具，免得模型白搜一次、白扣次数。 */
export const justDrawing = (prompt: string) =>
  /(?:画|生成|来).{0,14}(?:图|照片|相片|壁纸|头像|插画|海报)|^(?:请|帮我|给我|再)?画/.test(prompt)
  && !/今天|今日|现在|最新|最近|实时|新闻|天气|价格|多少钱|查|搜/.test(prompt);

/** 文件名由程序定：只留能用的字符，和已有的重名就加编号，不会盖掉旧图。 */
function readPictures(raw: unknown, taken: string[]): Picture[] {
  if (!Array.isArray(raw)) return [];
  const used = new Set(taken);
  return raw.slice(0, MAX_RUN_IMAGES).flatMap((item: unknown): Picture[] => {
    if (!item || typeof item !== 'object') return [];
    const { prompt: want, name, ratio } = Object.fromEntries(Object.entries(item));
    const prompt = text(want, 2000);
    if (!prompt) return [];
    const base = text(name, 40).replace(/\.\w+$/, '').replace(/[^\w\u4e00-\u9fff-]+/g, '-').replace(/^-+|-+$/g, '') || 'image';
    let path = `assets/${base}.jpg`;
    for (let n = 2; used.has(path); n++) path = `assets/${base}-${n}.jpg`;
    used.add(path);
    return isImagePath(path) ? [{ prompt, path, ratio: RATIOS.find((x) => x === ratio) ?? '16:9' }] : [];
  });
}

/** 模型的结论由这里把关：种类、字段、条数、长度都要合格，不合格就算这一步失败。 */
export function parsePlan(raw: string, now: { isEdit: boolean; justAsked: boolean; taken?: string[] }): Verdict {
  const data = parseObject(raw);
  const reply = within(data.reply, MAX_REPLY);

  if (data.kind === 'answer') {
    if (!reply) throw new PlanError('回答是空的');
    // 建议要能一眼看完，太长的不要。
    return { kind: 'answer', reply, suggestions: list(data.suggestions, 100).filter((s) => s.length <= 24).slice(0, 3) };
  }

  if (data.kind === 'ask') {
    if (now.justAsked) throw new PlanError('刚问过又接着问');
    const question = within(data.question, MAX_REPLY);
    const options = list(data.options, 40).slice(0, 4);
    if (!question || options.length < 2) throw new PlanError('反问的内容不完整');
    return { kind: 'ask', reply: question, suggestions: options };
  }

  const title = text(data.title, 30);
  if (data.kind === 'image') {
    const images = readPictures(data.images, now.taken ?? []);
    if (!images.length) throw new PlanError('没有说明要画什么');
    return {
      kind: 'image', reply, request: images.map((i) => i.prompt).join('\n'), images,
      plan: { title: title || '一张图片', features: [], dropped: [], voice: { needed: false, lines: [] } },
    };
  }

  if (data.kind !== 'build') throw new PlanError('没有说明要回答还是要做');
  const request = text(data.request, 300);
  const features = list(data.features, 80);
  if (!title) throw new PlanError('规划结果缺少标题');
  if (features.length < (now.isEdit ? 1 : 3)) throw new PlanError('规划结果的功能清单不完整');
  // 超出上限的条目移到“这次没做”，不悄悄丢掉。
  const max = now.isEdit ? 12 : 6;
  return {
    kind: 'build',
    reply,
    request,
    plan: {
      title,
      features: features.slice(0, max),
      dropped: [...features.slice(max), ...list(data.dropped, 120).slice(0, 12)],
      // 配音还没有接入，结构先留着。
      voice: { needed: false, lines: [] },
    },
  };
}
