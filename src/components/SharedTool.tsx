'use client';

import { useEffect, useState } from 'react';
import { post } from '@/lib/client';
import { sharedShelf, type Shelf } from '@/lib/pictures';
import { isSnapshot, type Snapshot } from '@/lib/versions';
import { Logo } from './Logo';
import { Pictures } from './Pictures';
import { Sample } from './Sample';

export function SharedTool() {
  const [item, setItem] = useState<Snapshot | null>(null);
  const [shelf, setShelf] = useState<Shelf | null>(null);
  const [notice, setNotice] = useState('正在打开分享…');
  useEffect(() => {
    let request = 0;
    const open = async () => {
      const current = ++request;
      setItem(null);
      setNotice('正在打开分享…');
      try {
        const token = location.hash.slice(1);
        const next = await post<unknown>('/api/share', { token });
        if (!isSnapshot(next)) throw new Error('分享内容不完整。');
        if (current !== request) return;
        setShelf(sharedShelf(token));
        setItem(next);
      } catch (error) {
        if (current === request) setNotice(error instanceof Error ? error.message : '暂时无法打开。');
      }
    };
    const resume = (event: PageTransitionEvent) => { if (event.persisted) void open(); };
    window.addEventListener('pageshow', resume);
    window.addEventListener('hashchange', open);
    void open();
    return () => {
      request++;
      window.removeEventListener('pageshow', resume);
      window.removeEventListener('hashchange', open);
    };
  }, []);
  return (
    <main className="shared">
      <header><Logo />{item && <span>版本 {item.number} · 只读试用，刷新后重置</span>}</header>
      {item && shelf ? !item.html ? <Pictures images={item.files.images} shelf={shelf} /> : <Sample shelf={shelf} html={item.html} title="分享的小工具" /> : <p role="status">{notice}</p>}
    </main>
  );
}
