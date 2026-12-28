import { useMemo } from 'react';
import { buildSrcDoc, SANDBOX } from '@/lib/sandbox';
import type { AppData } from '@/lib/types';

// 不注册到 usePreview。这里的交互只改变副本，不能写入项目。
export function Sample({ html, data, title }: { html: string; data?: AppData; title: string }) {
  const doc = useMemo(() => buildSrcDoc(html, data ?? {}), [html, data]);
  return <iframe className="frame sample" title={title} sandbox={SANDBOX} referrerPolicy="no-referrer" srcDoc={doc} />;
}
