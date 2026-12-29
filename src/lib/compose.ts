import { ENTRY, type Tree } from './files.ts';

/**
 * 多文件合成一份网页。预览、下载、分享都用这一个，看到的才是同一个东西。
 * 只支持普通 CSS 和经典 JavaScript，按入口里写的顺序加载。
 */

type Attrs = Record<string, string>;
type Tag = { name: string; attrs: Attrs; start: number; end: number; /** 脚本和样式这类标签，连同内容和结束标签一起到哪里。 */ close: number };

const RAW = new Set(['script', 'style', 'textarea', 'title']);

/** 找到标签结束的 '>'，跳过引号里的。 */
function tagEnd(html: string, from: number): number {
  let quote = '';
  for (let i = from; i < html.length; i++) {
    const ch = html[i];
    if (quote) { if (ch === quote) quote = ''; }
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '>') return i;
  }
  return -1;
}

function readAttrs(source: string): Attrs {
  const attrs: Attrs = Object.create(null);
  for (const m of source.matchAll(/([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    attrs[m[1].toLowerCase()] ??= m[2] ?? m[3] ?? m[4] ?? '';
  }
  return attrs;
}

/** 列出开始标签。注释、脚本和样式里面的文字不算标签。 */
function tags(html: string): Tag[] {
  const found: Tag[] = [];
  const lower = html.toLowerCase();
  let at = 0;
  while ((at = html.indexOf('<', at)) >= 0) {
    if (html.startsWith('<!--', at)) {
      const end = html.indexOf('-->', at + 4);
      if (end < 0) break;
      at = end + 3;
      continue;
    }
    const name = /^<([a-z][\w-]*)/i.exec(html.slice(at, at + 40))?.[1].toLowerCase();
    if (!name) { at++; continue; }
    const end = tagEnd(html, at + 1 + name.length);
    if (end < 0) break;
    let close = end + 1;
    if (RAW.has(name)) {
      const finish = lower.indexOf(`</${name}`, end + 1);
      if (finish < 0) break;
      close = html.indexOf('>', finish) + 1 || html.length;
    }
    found.push({ name, attrs: readAttrs(html.slice(at + 1 + name.length, end)), start: at, end: end + 1, close });
    at = close;
  }
  return found;
}

const EXTERNAL = /^(?:[a-z][a-z\d+.-]*:|\/\/|#|$)/i;
const URL_IN_CSS = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s]+))\s*\)/gi;

/** 把引用算成项目里的路径。先按写它的文件所在位置算，再按项目最外层算。 */
function resolve(tree: Tree, from: string, ref: string): string | null {
  const clean = ref.trim().replace(/[?#].*$/, '');
  const walk = (base: string[]) => {
    const parts = [...base];
    for (const part of clean.replace(/^\//, '').split('/')) {
      if (part === '..') parts.pop();
      else if (part && part !== '.') parts.push(part);
    }
    return parts.join('/');
  };
  const known = (path: string) => Object.hasOwn(tree.text, path) || Object.hasOwn(tree.images, path);
  return [walk(from.split('/').slice(0, -1)), walk([])].find(known) ?? null;
}

const IMAGE = 'shunshou-image:';
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 图片路径换成内部编号，打开时再换成真正的图片。脚本里用引号写的路径也认。 */
function nameImages(tree: Tree, source: string): string {
  const paths = Object.keys(tree.images).sort((a, b) => b.length - a.length);
  if (!paths.length) return source;
  const pattern = new RegExp(`(["'\`(=]\\s*)(?:\\.{0,2}/)*(${paths.map(escape).join('|')})(?=\\s*["'\`)>\\s])`, 'g');
  return source.replace(pattern, (_all, lead: string, path: string) => `${lead}${IMAGE}${tree.images[path]}`);
}

/** 写进标签里的内容不能提前把标签关掉。斜杠和感叹号前加反斜杠，在字符串里意思不变。 */
const safeScript = (code: string) => code.replace(/<\/(?=script)/gi, '<\\/').replace(/<!--/g, '<\\!--');
const safeStyle = (code: string) => code.replace(/<\/(?=style)/gi, '<\\/');

const svgUri = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg).replace(/[()']/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`;

export type Composed = { html: string; problems: string[] };

export function compose(tree: Tree): Composed {
  const entry = Object.hasOwn(tree.text, ENTRY) ? tree.text[ENTRY] : null;
  if (entry === null) return { html: '', problems: [`缺少入口文件 ${ENTRY}。`] };
  const problems: string[] = [];
  const add = (problem: string) => { if (!problems.includes(problem)) problems.push(problem); };

  const find = (from: string, ref: string): string | null => {
    const path = resolve(tree, from, ref);
    if (!path) add(`${from} 引用的文件不存在：${ref.slice(0, 80)}`);
    return path;
  };
  /** 脚本里写死的图片路径。拼出来的路径看不出来，不管。 */
  const scriptOf = (path: string, code: string): string => {
    for (const m of code.matchAll(/["'`](?:\.{0,2}\/)*(assets\/[^"'`$\n]{1,80}\.(?:jpg|jpeg|png|webp))["'`]/gi)) find(path, m[1]);
    return nameImages(tree, code);
  };
  const styleOf = (path: string, css: string): string => {
    if (/@import\b/i.test(css.replace(/\/\*[\s\S]*?\*\//g, ''))) add(`${path} 用了 @import。样式文件要在 ${ENTRY} 里用 link 引入。`);
    const inlined = css.replace(URL_IN_CSS, (all, a?: string, b?: string, c?: string) => {
      const ref = a ?? b ?? c ?? '';
      if (EXTERNAL.test(ref)) return all;
      const target = find(path, ref);
      if (!target) return all;
      return Object.hasOwn(tree.images, target) ? `url("${IMAGE}${tree.images[target]}")` : `url("${svgUri(tree.text[target])}")`;
    });
    return inlined;
  };

  let html = '';
  let at = 0;
  const deferred: string[] = [];
  const put = (tag: Tag, end: number, text: string) => {
    html += entry.slice(at, tag.start) + text;
    at = end;
  };
  for (const tag of tags(entry)) {
    const { name, attrs } = tag;
    if (name === 'link' && /\bstylesheet\b/i.test(attrs.rel ?? '') && !EXTERNAL.test(attrs.href ?? '')) {
      const path = find(ENTRY, attrs.href);
      if (!path) continue;
      if (!path.endsWith('.css')) { add(`${ENTRY} 把 ${path} 当成样式引入了。`); continue; }
      const media = attrs.media ? ` media="${attrs.media.replace(/"/g, '&quot;')}"` : '';
      put(tag, tag.end, `<style${media}>\n${safeStyle(styleOf(path, tree.text[path]))}\n</style>`);
    } else if (name === 'script' && /^module$/i.test(attrs.type ?? '')
      && ('src' in attrs || /^\s*(?:import|export)\b/m.test(entry.slice(tag.end, tag.close)))) {
      add('不支持 type="module" 和 import，改成按顺序引入的普通脚本。');
    } else if (name === 'script' && 'src' in attrs && !EXTERNAL.test(attrs.src)) {
      const path = find(ENTRY, attrs.src);
      if (!path) continue;
      if (!path.endsWith('.js')) { add(`${ENTRY} 把 ${path} 当成脚本引入了。`); continue; }
      const code = `<script>\n${safeScript(scriptOf(path, tree.text[path]))}\n</script>`;
      // 写了 defer 的脚本要等页面内容都在了才运行，挪到最后，顺序不变。
      const late = 'defer' in attrs || 'async' in attrs;
      if (late) deferred.push(code);
      put(tag, tag.close, late ? '' : code);
    } else if (name === 'style') {
      put(tag, tag.close, entry.slice(tag.start, tag.end) + styleOf(ENTRY, entry.slice(tag.end, tag.close)));
    } else if (name === 'script') {
      put(tag, tag.close, scriptOf(ENTRY, entry.slice(tag.start, tag.close)));
    } else if (name !== 'a' && name !== 'textarea' && name !== 'title') {
      // 图片等其他引用。
      let text = entry.slice(tag.start, tag.end);
      for (const key of ['src', 'poster', name === 'link' ? 'href' : '']) {
        const ref = key && attrs[key];
        if (!ref || EXTERNAL.test(ref)) continue;
        const path = find(ENTRY, ref);
        if (path && Object.hasOwn(tree.text, path)) text = text.replace(ref, () => svgUri(tree.text[path]));
      }
      text = nameImages(tree, text);
      if (text !== entry.slice(tag.start, tag.end)) put(tag, tag.end, text);
    }
  }
  html += entry.slice(at);
  if (deferred.length) {
    const cut = html.toLowerCase().lastIndexOf('</body');
    const where = cut < 0 ? html.length : cut;
    html = html.slice(0, where) + deferred.join('\n') + '\n' + html.slice(where);
  }
  return { html, problems };
}

/** 网页里用到了哪些图片。 */
export const imagesIn = (html: string): string[] =>
  [...new Set([...html.matchAll(new RegExp(`${IMAGE}([a-f0-9-]{36})`, 'g'))].map((m) => m[1]))];

/** 把内部编号换成真正的图片数据，得到一份断网也能打开的网页。取不到的图片留空。 */
export async function withImages(html: string, load: (id: string) => Promise<string | null>): Promise<string> {
  const found = new Map(await Promise.all(imagesIn(html).map(async (id) => [id, await load(id)] as const)));
  return html.replace(new RegExp(`${IMAGE}([a-f0-9-]{36})`, 'g'), (_all, id: string) => found.get(id) ?? 'data:,');
}
