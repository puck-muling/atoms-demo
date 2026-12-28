import type { Plan } from '../lib/types.ts';

export class PlanError extends Error {}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const list = (v: unknown, max: number) =>
  Array.isArray(v) ? v.map((x) => text(x, max)).filter(Boolean) : [];

/** 模型返回的计划由这里把关：字段、条数、长度都要合格，不合格就算这一步失败。 */
export function parsePlan(raw: string, isEdit: boolean): Plan {
  const body = raw.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const from = body.indexOf('{');
  const to = body.lastIndexOf('}');
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(body.slice(from, to + 1));
  } catch {
    throw new PlanError('规划结果的格式不对');
  }

  const unsupported = text(data.unsupported, 200) || null;
  const title = text(data.title, 30);
  const features = [...new Set(list(data.features, 80))];
  const dropped = list(data.dropped, 120).slice(0, 12);

  if (!unsupported) {
    if (!title) throw new PlanError('规划结果缺少标题');
    if (features.length < (isEdit ? 1 : 3)) throw new PlanError('规划结果的功能清单不完整');
  }
  // 超出上限的条目移到“这次没做”，不悄悄丢掉。
  const max = isEdit ? 12 : 6;
  return {
    title: title || '未命名',
    features: features.slice(0, max),
    dropped: [...features.slice(max), ...dropped],
    // 配音还没有接入，结构先留着。
    voice: { needed: false, lines: [] },
    unsupported,
  };
}
