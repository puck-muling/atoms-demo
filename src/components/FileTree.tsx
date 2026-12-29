'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { Tree } from '@/lib/files';
import { folders, pathsOf, type Mark, type Node as Entry } from './work-files';

const KIND: Record<string, string> = { html: '<>', css: '#', js: 'JS', svg: '◇' };
const kindOf = (path: string) => path.split('.').pop() ?? '';

type Props = {
  tree: Tree;
  current: string;
  marks: Record<string, Mark>;
  onOpen: (path: string) => void;
  /** 图片缩略图的地址。 */
  imageUrl: (id: string) => string;
};

/** 左边是文件夹。手机上收成一个按钮，点开再选。 */
export function FileTree({ tree, current, marks, onOpen, imageUrl }: Props) {
  const nodes = useMemo(() => folders(pathsOf(tree)), [tree]);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [sheet, setSheet] = useState(false);
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!sheet) return;
    const leave = (e: Event) => { if (!(e.target instanceof Node) || !box.current?.contains(e.target)) setSheet(false); };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setSheet(false); };
    document.addEventListener('pointerdown', leave);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', leave); document.removeEventListener('keydown', escape); };
  }, [sheet]);

  const draw = (list: Entry[]) => (
    <ul>
      {list.map((n) => (
        <li key={n.path}>
          {n.children ? (
            <>
              <button type="button" className="folder" aria-expanded={!closed.has(n.path)} onClick={() => setClosed((now) => {
                const next = new Set(now);
                if (!next.delete(n.path)) next.add(n.path);
                return next;
              })}>{n.name}</button>
              {!closed.has(n.path) && draw(n.children)}
            </>
          ) : (
            <button type="button" className="file" aria-current={n.path === current || undefined} title={n.path}
              onClick={() => { onOpen(n.path); setSheet(false); }}>
              {Object.hasOwn(tree.images, n.path)
                ? <img src={imageUrl(tree.images[n.path])} alt="" />
                : <i data-kind={kindOf(n.path)} aria-hidden="true">{KIND[kindOf(n.path)] ?? '·'}</i>}
              <span>{n.name}</span>
              {marks[n.path] && <em>{marks[n.path]}</em>}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
  return (
    <nav className="tree" aria-label="项目文件" ref={box} data-open={sheet}>
      <button type="button" className="pick-file" aria-expanded={sheet} onClick={() => setSheet(!sheet)}>{current}</button>
      <div className="tree-list">{draw(nodes)}</div>
    </nav>
  );
}
