import { withImages } from './compose.ts';

const toDataUri = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

/** 隔离框不能联网，图片要先取回来写进网页里。同一张图只取一次。没取到的下次再试。 */
export function pictureShelf(fetchImage: (id: string) => Promise<Response>) {
  const got = new Map<string, Promise<string | null>>();
  const load = (id: string) => {
    let one = got.get(id);
    if (!one) {
      one = fetchImage(id).then(async (res) => (res.ok ? toDataUri(await res.blob()) : null)).catch(() => null)
        .then((uri) => { if (!uri) got.delete(id); return uri; });
      got.set(id, one);
    }
    return one;
  };
  return { load, fill: (html: string) => withImages(html, load) };
}
export type Shelf = ReturnType<typeof pictureShelf>;

export const ownShelf = (api: string) => pictureShelf((id) => fetch(`${api}/images/${id}`));
export const sharedShelf = (token: string) => pictureShelf((image) => fetch('/api/share/image', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, image }), cache: 'no-store',
}));
