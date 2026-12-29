'use client';

import { useEffect, useState } from 'react';
import type { Shelf } from '@/lib/pictures';

type Shown = { path: string; uri: string; size: string };

/** 只要图片时，右边直接看图、下载。图片和网页一样从 shelf 取，分享页也能用。 */
export function Pictures({ images, shelf, download = true }: { images: Record<string, string>; shelf: Shelf; download?: boolean }) {
  const [shown, setShown] = useState<Shown[] | null>(null);
  const [sizes, setSizes] = useState<Record<string, string>>({});
  const key = JSON.stringify(images);
  useEffect(() => {
    let gone = false;
    const wanted: Record<string, string> = JSON.parse(key);
    void Promise.all(Object.entries(wanted).map(async ([path, id]): Promise<Shown> => {
      const uri = await shelf.load(id) ?? '';
      const kb = Math.round((uri.length - uri.indexOf(',')) * 0.75 / 1024);
      return { path, uri, size: `${kb.toLocaleString()} KB` };
    })).then((all) => { if (!gone) setShown(all); });
    return () => { gone = true; };
  }, [key, shelf]);
  if (!shown) return <div className="empty"><p role="status">正在取图片…</p></div>;
  return (
    <div className="pictures" data-many={shown.length > 1}>
      {shown.map(({ path, uri, size }) => {
        const name = path.split('/').pop()!;
        return (
          <figure key={path}>
            {uri ? (
              <img src={uri} alt={name} onLoad={(e) => {
                const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
                setSizes((all) => ({ ...all, [path]: `${w} × ${h}，${size}` }));
              }} />
            ) : <p>这张图片没有取到，刷新再试。</p>}
            <figcaption>
              <span>{name}</span>{sizes[path] && <span>{sizes[path]}</span>}
              {download && uri && <a className="button" href={uri} download={name}>下载图片</a>}
            </figcaption>
          </figure>
        );
      })}
    </div>
  );
}
