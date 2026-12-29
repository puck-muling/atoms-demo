import 'server-only';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isImageId } from '../lib/files.ts';
import { MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS } from '../lib/limits.ts';
import { dataFile } from './database.ts';

export type Mime = 'image/jpeg' | 'image/png' | 'image/webp';
export type Checked = { mime: Mime; ext: 'jpg' | 'png' | 'webp'; width: number; height: number };

/** 只看文件内容，不信对方说的格式。认不出、太大或像素太多都不要。 */
export function checkImage(b: Buffer): Checked | null {
  if (b.length < 30 || b.length > MAX_IMAGE_BYTES) return null;
  const size = jpegSize(b) ?? pngSize(b) ?? webpSize(b);
  if (!size || size.width < 16 || size.height < 16 || size.width * size.height > MAX_IMAGE_PIXELS) return null;
  return size;
}
function pngSize(b: Buffer): Checked | null {
  if (b.readUInt32BE(0) !== 0x89504e47 || b.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { mime: 'image/png', ext: 'png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}
function webpSize(b: Buffer): Checked | null {
  if (b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') return null;
  const kind = b.toString('latin1', 12, 16);
  const at = { mime: 'image/webp', ext: 'webp' } as const;
  if (kind === 'VP8X') return { ...at, width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
  if (kind === 'VP8 ') return { ...at, width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  if (kind !== 'VP8L') return null;
  const bits = b.readUInt32LE(21);
  return { ...at, width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
}
function jpegSize(b: Buffer): Checked | null {
  if (b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return null;
  let at = 2;
  while (at + 9 < b.length && b[at] === 0xff) {
    const mark = b[at + 1];
    if (mark >= 0xc0 && mark <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(mark)) {
      return { mime: 'image/jpeg', ext: 'jpg', width: b.readUInt16BE(at + 7), height: b.readUInt16BE(at + 5) };
    }
    at += 2 + b.readUInt16BE(at + 2);
  }
  return null;
}

const folder = () => {
  const dir = dataFile('images');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
};
const EXT: Record<Mime, Checked['ext']> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const isMime = (v: string): v is Mime => Object.hasOwn(EXT, v);

/** 文件名是服务器自己发的编号，和用户、模型写的路径没有关系。先写临时文件再改名，不会留下半张图。 */
export function writeImage(bytes: Buffer, checked: Checked): string {
  const id = randomUUID();
  const file = join(folder(), `${id}.${checked.ext}`);
  writeFileSync(`${file}.tmp`, bytes, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
  return id;
}
export function readImage(id: string, mime: string): Buffer | null {
  if (!isImageId(id) || !isMime(mime)) return null;
  try { return readFileSync(join(folder(), `${id}.${EXT[mime]}`)); } catch { return null; }
}
export function removeImage(id: string): void {
  if (isImageId(id)) Object.values(EXT).forEach((ext) => rmSync(join(folder(), `${id}.${ext}`), { force: true }));
}
/** 数据库里已经没有记录的图片文件。刚写下的先不动，它的记录可能马上就到。 */
export function sweepImages(known: (id: string) => boolean, olderThan = 60 * 60_000): number {
  const dir = folder();
  const stale = readdirSync(dir).filter((name) => {
    const id = name.split('.')[0];
    return isImageId(id) && !known(id) && Date.now() - (statSync(join(dir, name), { throwIfNoEntry: false })?.mtimeMs ?? Infinity) > olderThan;
  });
  stale.forEach((name) => rmSync(join(dir, name), { force: true }));
  return stale.length;
}
