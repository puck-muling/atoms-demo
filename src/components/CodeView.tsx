'use client';

import { useEffect, useMemo, useRef } from 'react';

const HTML = /(<!--[\s\S]*?-->)|(<\/?[!a-zA-Z][\w-]*)|("[^"\n]*"|'[^'\n]*')/g;
const CSS = /(\/\*[\s\S]*?\*\/)|([^{};\n]+(?=\s*\{))|("[^"\n]*"|'[^'\n]*'|url\([^)\n]*\)|#[\da-fA-F]{3,8}\b)/g;
const JS = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(\b(?:const|let|var|function|return|if|else|for|while|of|in|new|class|try|catch|finally|throw|typeof|async|await|switch|case|break|continue|default|null|true|false|this)\b)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\b[\w$]+(?=\())/g;
const NAMES = ['note', 'word', 'value', 'call'];

/** 只上色，全部当文字显示。长文件限制节点数量，不拖慢页面。 */
function highlight(code: string, path: string) {
  const tokens = path.endsWith('.css') ? CSS : path.endsWith('.js') ? JS : HTML;
  const parts = [];
  let offset = 0;
  for (const match of code.matchAll(tokens)) {
    if (parts.length >= 6000) break;
    const kind = match.slice(1).findIndex((m) => m !== undefined);
    parts.push(code.slice(offset, match.index), <span key={match.index} className={NAMES[kind]}>{match[0]}</span>);
    offset = match.index + match[0].length;
  }
  parts.push(code.slice(offset));
  return parts;
}

export function CodeView({ code, path, writing }: { code: string; path: string; writing: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const content = useMemo(() => highlight(code, path), [code, path]);
  const count = useMemo(() => code.split('\n').length, [code]);
  const gutter = useMemo(() => Array.from({ length: count }, (_, i) => i + 1).join('\n'), [count]);

  // 换了文件，或者写完了，回到开头。
  useEffect(() => {
    follow.current = true;
    if (!writing) box.current?.scrollTo({ top: 0, left: 0 });
  }, [writing, path]);
  useEffect(() => {
    const el = box.current;
    if (writing && follow.current && el) el.scrollTop = el.scrollHeight;
  }, [code, writing]);

  if (!code) return <div className="empty"><p>{writing ? '代码马上出现在这里。' : '还没有代码。'}</p></div>;
  return (
    <div
      ref={box}
      className="code"
      data-writing={writing}
      tabIndex={0}
      aria-label={`${path} 的代码`}
      // 往上翻看时不再自动滚到底，翻回底部再继续跟。
      onScroll={(e) => {
        const el = e.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      <pre className="gutter" aria-hidden="true">{gutter}</pre>
      <pre><code>{content}</code></pre>
    </div>
  );
}
