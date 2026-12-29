import { useEffect, useMemo, useState } from 'react';
import { imagesIn } from '@/lib/compose';
import type { Shelf } from '@/lib/pictures';
import { buildSrcDoc, SANDBOX } from '@/lib/sandbox';
import type { AppData } from '@/lib/types';

// 不注册到 usePreview。这里的交互只改变副本，不能写入项目。
export function Sample({ html, data, title, shelf }: { html: string; data?: AppData; title: string; shelf: Shelf }) {
  // 有图片的先取回来再打开，免得先闪一下没有图的样子。
  const [full, setFull] = useState<{ html: string; full: string } | null>(null);
  const plain = useMemo(() => imagesIn(html).length === 0, [html]);
  useEffect(() => {
    if (plain) return;
    let gone = false;
    void shelf.fill(html).then((next) => { if (!gone) setFull({ html, full: next }); });
    return () => { gone = true; };
  }, [html, plain, shelf]);
  const ready = plain ? html : full?.html === html ? full.full : '';
  const doc = useMemo(() => ready && buildSrcDoc(ready, data ?? {}), [ready, data]);
  return <iframe className="frame sample" title={title} sandbox={SANDBOX} referrerPolicy="no-referrer" srcDoc={doc} />;
}
