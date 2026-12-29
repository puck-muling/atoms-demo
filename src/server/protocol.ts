import type { ModelId } from '../lib/types.ts';

/** 对话的内部格式。两种接口的写法不同，进出都在这里换算，别处只认这一种。 */
export type ToolCall = { id: string; name: string; /** 模型写的参数原文，由工具自己校验。 */ args: string };
/** 思考内容和签名要原样带回去，只对写出它的那个模型有用。DeepSeek 没有签名，留空。 */
export type Native = { model: ModelId; blocks: Block[] };
export type Block =
  | { type: 'thinking'; thinking: string; signature: string }
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> };
export type Message =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; calls: ToolCall[]; native?: Native }
  | { role: 'tool'; id: string; content: string; failed: boolean };

export type ToolSpec = {
  name: string;
  description: string;
  parameters: { type: 'object'; properties: Record<string, { type: 'string'; description: string; enum?: string[] }>; required: string[] };
};

/** 参数不是一个对象就返回 null，不猜。 */
export function parseArgs(raw: string): Record<string, unknown> | null {
  if (!raw.trim()) return {};
  try {
    const data: unknown = JSON.parse(raw);
    return data && typeof data === 'object' && !Array.isArray(data) ? Object.fromEntries(Object.entries(data)) : null;
  } catch {
    return null;
  }
}

/** 对话里模型说过的每一轮，是不是都出自这个模型。 */
export const allOwn = (messages: Message[], model: ModelId) => messages.every((m) => m.role !== 'assistant' || m.native?.model === model);

export function toOpenAI(messages: Message[], model: ModelId): object[] {
  return messages.map((m) => {
    if (m.role === 'tool') return { role: 'tool', tool_call_id: m.id, content: m.content };
    if (m.role !== 'assistant') return m;
    return {
      role: 'assistant', content: m.content || null,
      ...(m.native?.model === model && { reasoning_content: m.native.blocks.map((b) => (b.type === 'thinking' ? b.thinking : '')).join('') }),
      // 写坏的参数不能原样带回去，服务会拒收整段对话。
      ...(m.calls.length && {
        tool_calls: m.calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: parseArgs(c.args) ? c.args || '{}' : '{}' } })),
      }),
    };
  });
}
export const toolsOpenAI = (tools: ToolSpec[]) => tools.map((t) => ({ type: 'function', function: t }));

export function toAnthropic(messages: Message[], model: ModelId): { system: string; messages: object[] } {
  const out: { role: 'user' | 'assistant'; content: string | object[] }[] = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'user') out.push({ role: 'user', content: m.content });
    else if (m.role === 'assistant') {
      out.push({
        role: 'assistant',
        content: m.native?.model === model ? m.native.blocks : [
          ...(m.content ? [{ type: 'text', text: m.content }] : []),
          ...m.calls.map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: parseArgs(c.args) ?? {} })),
        ],
      });
    } else if (m.role === 'tool') {
      const block = { type: 'tool_result', tool_use_id: m.id, content: m.content, ...(m.failed && { is_error: true }) };
      const last = out.at(-1);
      // 一次要了几个工具，结果要放在同一条里一起还回去。
      if (last?.role === 'user' && Array.isArray(last.content)) last.content.push(block);
      else out.push({ role: 'user', content: [block] });
    }
  }
  return { system: messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n'), messages: out };
}
export const toolsAnthropic = (tools: ToolSpec[]) =>
  tools.map(({ name, description, parameters }) => ({ name, description, input_schema: parameters }));

/** 从还没写完的参数里取出某个文字字段，边写边显示用。done 表示这个字段已经写完。 */
export function peek(raw: string, key: string): { text: string; done: boolean } | null {
  const head = new RegExp(`^\\s*\\{(?:\\s*"(?:[^"\\\\]|\\\\.)*"\\s*:\\s*"(?:[^"\\\\]|\\\\.)*"\\s*,)*\\s*"${key}"\\s*:\\s*"`).exec(raw);
  if (!head) return null;
  let end = head[0].length;
  let done = false;
  while (end < raw.length) {
    if (raw[end] === '"') { done = true; break; }
    const step = raw[end] !== '\\' ? 1 : raw[end + 1] === 'u' ? 6 : 2;
    if (end + step > raw.length) break;
    end += step;
  }
  try {
    const text: unknown = JSON.parse(`"${raw.slice(head[0].length, end).replace(/\n/g, '\\n').replace(/\r/g, '').replace(/\t/g, '\\t')}"`);
    return typeof text === 'string' ? { text, done } : null;
  } catch {
    return null;
  }
}
