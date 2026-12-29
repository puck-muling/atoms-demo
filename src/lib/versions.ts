import { readTree, textPath, type Tree } from './files.ts';
import { MAX_FILES, MAX_HTML, MAX_SOURCE } from './limits.ts';

export const sources = {
  create: '首次制作', edit: '对话修改', repair: '自动修复', restore: '恢复历史', manual: '手动编辑', image: '生成图片',
};
export type Source = keyof typeof sources;
export type Entry = { number: number; source: Source; at: number };
export type Share = { number: number; token: string };
export type Catalog = { versions: Entry[]; share: Share | null };
export type Snapshot = { number: number; html: string; files: Tree };
/** 手动改的只带改过的文件，其余沿用当前版本。 */
export type Change = { files: Record<string, string> } | { restore: number };
export type Command =
  | { action: 'prepare'; base: number; change: Change }
  | { action: 'save'; base: number; change: Change; ticket: string; ok: true }
  | { action: 'share'; base: number }
  | { action: 'revoke'; token: string };

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
export const validToken = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v);
export const isEntry = (v: unknown): v is Entry => record(v) && positive(v.number) && positive(v.at)
  && typeof v.source === 'string' && Object.hasOwn(sources, v.source);
export const isShare = (v: unknown): v is Share => record(v) && positive(v.number) && validToken(v.token);
export const isCatalog = (v: unknown): v is Catalog => record(v) && Array.isArray(v.versions)
  && v.versions.every(isEntry) && (v.share === null || isShare(v.share));
export const isSnapshot = (v: unknown): v is Snapshot =>
  record(v) && positive(v.number) && typeof v.html === 'string' && v.html.length <= MAX_HTML && readTree(v.files) !== null;
export const isTicket = (v: unknown): v is { ticket: string } => record(v) && validToken(v.ticket);

function readFiles(v: unknown): Record<string, string> | null {
  if (!record(v)) return null;
  const files = Object.entries(v);
  if (!files.length || files.length > MAX_FILES) return null;
  const clean: Record<string, string> = {};
  for (const [path, content] of files) {
    if (textPath(path) !== path || typeof content !== 'string' || !content.trim()) return null;
    clean[path] = content;
  }
  return Object.values(clean).reduce((n, c) => n + c.length, 0) <= MAX_SOURCE ? clean : null;
}

export function parseCommand(v: unknown): Command | null {
  if (!record(v)) return null;
  const { action, base, token, ticket, change } = v;
  if (action === 'revoke' && validToken(token)) return { action, token };
  if (!positive(base)) return null;
  if (action === 'share') return { action, base };
  if (!record(change)) return null;
  const { restore, files: raw } = change;
  const files = restore === undefined ? readFiles(raw) : null;
  const version = positive(restore) && restore < base && raw === undefined ? { restore } : files ? { files } : null;
  if (!version) return null;
  if (action === 'prepare') return { action, base, change: version };
  if (action === 'save' && validToken(ticket) && v.ok === true) return { action, base, change: version, ticket, ok: true };
  return null;
}
