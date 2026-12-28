import { MAX_REPLY } from '../lib/limits.ts';
import type { Verdict } from '../lib/types.ts';

export class PlanError extends Error {}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const list = (v: unknown, max: number) =>
  Array.isArray(v) ? [...new Set(v.map((x) => text(x, max)).filter(Boolean))] : [];

/** 超出字数时，在最后一个完整的句子处收住。 */
function within(raw: unknown, max: number): string {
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

/** 模型的结论由这里把关：种类、字段、条数、长度都要合格，不合格就算这一步失败。 */
export function parsePlan(raw: string, now: { isEdit: boolean; justAsked: boolean }): Verdict {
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

  if (data.kind !== 'build') throw new PlanError('没有说明要回答还是要做');
  const title = text(data.title, 30);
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
