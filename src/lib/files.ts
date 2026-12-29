import { MAX_FILES, MAX_FILE_CHARS, MAX_SOURCE } from './limits.ts';

/** 项目里的文件。都是虚拟路径，只存在数据库里，和服务器上的真实文件没有关系。 */
export type Tree = {
  /** 路径对文字内容。 */
  text: Record<string, string>;
  /** 路径对图片编号。图片本身存在服务器数据目录，这里不放图片数据。 */
  images: Record<string, string>;
};

export const ENTRY = 'index.html';

const NAME = '[\\w\\u4e00-\\u9fff][\\w\\u4e00-\\u9fff-]*';
const TEXT_PATH = new RegExp(`^(?:${NAME}/){0,4}${NAME}(?:\\.${NAME})*\\.(?:css|js|svg)$`);
const IMAGE_PATH = new RegExp(`^assets/${NAME}\\.(?:jpg|png|webp)$`);
const IMAGE_ID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** 只接受项目里的相对路径和固定几种类型，别的一律返回 null。网页只有 index.html 一个入口。 */
export function textPath(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 100) return null;
  const path = raw.trim().replace(/^\.\//, '');
  return path === ENTRY || TEXT_PATH.test(path) ? path : null;
}
export const isImagePath = (path: string) => path.length <= 100 && IMAGE_PATH.test(path);
export const isImageId = (v: unknown): v is string => typeof v === 'string' && IMAGE_ID.test(v);

export const emptyTree = (): Tree => ({ text: {}, images: {} });
/** 旧版本只有一份完整网页，当成只有 index.html 的项目。 */
export const singlePage = (html: string): Tree => ({ text: { [ENTRY]: html }, images: {} });
export const copyTree = (tree: Tree): Tree => ({ text: { ...tree.text }, images: { ...tree.images } });

export const sourceSize = (tree: Tree) => Object.values(tree.text).reduce((n, content) => n + content.length, 0);

/** 数量和大小的上限。返回 null 表示没有超。 */
export function overLimit(tree: Tree): string | null {
  const count = Object.keys(tree.text).length + Object.keys(tree.images).length;
  if (count > MAX_FILES) return `文件太多，一个项目最多 ${MAX_FILES} 个。`;
  const long = Object.entries(tree.text).find(([, content]) => content.length > MAX_FILE_CHARS);
  if (long) return `${long[0]} 太长，一个文件最多 ${MAX_FILE_CHARS} 字。`;
  return sourceSize(tree) > MAX_SOURCE ? `代码太长，所有文件合起来最多 ${MAX_SOURCE} 字。` : null;
}

/** 从外面进来的文件（数据库、接口）在这里校验一次。 */
export function readTree(raw: unknown): Tree | null {
  if (!isRecord(raw) || !isRecord(raw.text) || !isRecord(raw.images)) return null;
  const tree = emptyTree();
  for (const [path, content] of Object.entries(raw.text)) {
    if (textPath(path) !== path || typeof content !== 'string') return null;
    tree.text[path] = content;
  }
  for (const [path, id] of Object.entries(raw.images)) {
    if (!isImagePath(path) || !isImageId(id)) return null;
    tree.images[path] = id;
  }
  return ENTRY in tree.text || Object.keys(tree.images).length > 0 ? tree : null;
}

export const sameTree = (a: Tree, b: Tree) => {
  const flat = (t: Tree) => JSON.stringify([Object.entries(t.text).sort(), Object.entries(t.images).sort()]);
  return flat(a) === flat(b);
};
