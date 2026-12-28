'use client';

import { useEffect, useMemo, useRef } from 'react';

export function CodeView({ code, writing }: { code: string; writing: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const count = useMemo(() => code.split('\n').length, [code]);
  const gutter = useMemo(() => Array.from({ length: count }, (_, i) => i + 1).join('\n'), [count]);

  useEffect(() => {
    follow.current = true;
    if (!writing) box.current?.scrollTo({ top: 0 });
  }, [writing]);
  useEffect(() => {
    const el = box.current;
    if (writing && follow.current && el) el.scrollTop = el.scrollHeight;
  }, [code, writing]);

  if (!code) {
    return <div className="empty"><p>{writing ? '代码马上出现在这里。' : '还没有代码。'}</p></div>;
  }
  return (
    <div
      ref={box}
      className="code"
      tabIndex={0}
      aria-label="网页代码"
      // 往上翻看时不再自动滚到底，翻回底部再继续跟。
      onScroll={(e) => {
        const el = e.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      <pre className="gutter" aria-hidden="true">{gutter}</pre>
      <pre><code>{code}</code></pre>
    </div>
  );
}
