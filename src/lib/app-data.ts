import type { AppData } from './types.ts';

const encoder = new TextEncoder();
export const dataBytes = (data: AppData) =>
  Object.entries(data).reduce((n, [k, v]) => n + encoder.encode(k).length + encoder.encode(v).length, 0);

/** 小工具的数据只能是“名字对文字”，和 localStorage 一样。别的格式一律不收。 */
export function readAppData(raw: unknown): AppData | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entries = Object.entries(raw);
  return entries.every(([, v]) => typeof v === 'string') ? Object.fromEntries(entries) : null;
}
