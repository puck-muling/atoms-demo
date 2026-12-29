import { ENTRY, type Tree } from '../lib/files.ts';
import type { Step } from '../lib/types.ts';

/** 文件在这次任务里的变化，显示在文件名旁边。 */
export type Mark = '新' | '改过' | '在写';
export type Node = { name: string; path: string; children: Node[] | null };

/** 路径变成文件夹树：入口在最前面，文件夹按样式、脚本、图片的顺序，其余按名字。 */
export function folders(paths: string[]): Node[] {
  const top: Node[] = [];
  for (const path of paths) {
    let level = top;
    const parts = path.split('/');
    parts.forEach((name, i) => {
      const at = parts.slice(0, i + 1).join('/');
      let node = level.find((n) => n.path === at);
      if (!node) level.push(node = { name, path: at, children: i < parts.length - 1 ? [] : null });
      if (node.children) level = node.children;
    });
  }
  const order = ['styles', 'scripts', 'assets'];
  const rank = (n: Node) => (n.path === ENTRY ? -1 : n.children ? (order.indexOf(n.name) + 1 || order.length + 1) : order.length + 2);
  const sort = (nodes: Node[]): Node[] => nodes
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'zh-CN'))
    .map((n) => (n.children ? { ...n, children: sort(n.children) } : n));
  return sort(top);
}

/** 只看真的动过的文件。没做成的步骤不算。 */
export function marksOf(steps: Step[]): Record<string, Mark> {
  const marks: Record<string, Mark> = {};
  for (const s of steps) {
    if (!s.target || !['write', 'edit', 'image'].includes(s.kind) || s.state === 'failed') continue;
    if (s.state === 'active') marks[s.target] = '在写';
    else marks[s.target] = marks[s.target] === '新' || s.created || s.kind === 'image' ? '新' : '改过';
  }
  return marks;
}

export const pathsOf = (tree: Tree) => [...Object.keys(tree.text), ...Object.keys(tree.images)];

/** 没点过别的文件时看哪个：正在写的，否则最后动过的，再否则入口。 */
export function fileToShow(tree: Tree, steps: Step[], picked: string | null): string {
  const has = (path: string) => Object.hasOwn(tree.text, path) || Object.hasOwn(tree.images, path);
  if (picked && has(picked)) return picked;
  const touched = steps.filter((s) => (s.kind === 'write' || s.kind === 'edit') && s.state !== 'failed' && has(s.target));
  return (touched.findLast((s) => s.state === 'active') ?? touched.at(-1))?.target ?? (has(ENTRY) ? ENTRY : pathsOf(tree)[0] ?? ENTRY);
}
