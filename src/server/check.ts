import 'server-only';
import vm from 'node:vm';
import { checkHtml } from '../lib/app-html.ts';
import { compose } from '../lib/compose.ts';
import { ENTRY, overLimit, type Tree } from '../lib/files.ts';

/** 只匹配浏览器会按经典脚本执行的 type；module、JSON、模板等都不在其中。 */
const CLASSIC_JS = /^(?:(?:text|application)\/(?:x-)?(?:java|ecma)script[\d.]*|text\/(?:jscript|livescript))$/i;

function shouldCheck(attrs: string): boolean {
  if (/\bsrc\s*=/i.test(attrs)) return false;
  const match = attrs.match(/\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
  if (!match) return true;
  const raw = (match[1] ?? match[2] ?? match[3] ?? '').split(';')[0].trim();
  return !raw || CLASSIC_JS.test(raw);
}

/** 找到 <script ...> 的结束 '>'，跳过引号里的 '>'。 */
function tagEnd(html: string, from: number): number {
  let quote: string | null = null;
  for (let i = from; i < html.length; i++) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

/**
 * 提取 HTML 中按经典脚本执行的 <script> 内容，用 vm.Script 只解析语法、绝不执行。
 * 返回 null 表示没有语法错误，否则返回简短错误说明。
 */
export function checkScriptSyntax(html: string): string | null {
  const lower = html.toLowerCase();
  let pos = 0;
  while (pos < html.length) {
    const commentAt = lower.indexOf('<!--', pos);
    const scriptAt = lower.indexOf('<script', pos);
    if (scriptAt < 0) break;
    if (commentAt >= 0 && commentAt < scriptAt) {
      const commentEnd = lower.indexOf('-->', commentAt + 4);
      if (commentEnd < 0) break;
      pos = commentEnd + 3;
      continue;
    }
    const after = lower[scriptAt + 7];
    if (after && !/[\s>/]/.test(after)) {
      pos = scriptAt + 7;
      continue;
    }
    const openEnd = tagEnd(html, scriptAt + 7);
    if (openEnd < 0) break;
    const closeAt = lower.indexOf('</script', openEnd + 1);
    if (closeAt < 0) break;
    const attrs = html.slice(scriptAt + 7, openEnd);
    const code = html.slice(openEnd + 1, closeAt);
    const closeEnd = html.indexOf('>', closeAt + 8);
    pos = closeEnd < 0 ? closeAt + 8 : closeEnd + 1;

    if (!shouldCheck(attrs) || !code.trim()) continue;
    const wrong = syntaxError(code);
    if (wrong) return `生成的脚本有语法错误（${wrong}）`;
  }
  return null;
}

/** 只解析，不执行。返回简短的错误说明。 */
function syntaxError(code: string, file?: string): string | null {
  try {
    new vm.Script(code, { filename: file });
    return null;
  } catch (error) {
    const line = file && error instanceof Error ? /^[^\n]*:(\d+)\n/.exec(error.stack ?? '')?.[1] : undefined;
    const raw = error instanceof Error ? error.message : '语法错误';
    return `${raw.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80)}${line ? `，第 ${line} 行` : ''}`;
  }
}

/** 整个项目的检查：上限、引用、脚本语法、合成后的网页。problems 为空才算通过。 */
export function checkTree(tree: Tree, previous?: { html: string; keepsFeatures: boolean }): { html: string; problems: string[] } {
  const limit = overLimit(tree);
  if (limit) return { html: '', problems: [limit] };
  const { html, problems } = compose(tree);
  if (!Object.hasOwn(tree.text, ENTRY)) return { html, problems };
  for (const [path, code] of Object.entries(tree.text)) {
    if (!path.endsWith('.js')) continue;
    const wrong = syntaxError(code, path);
    if (wrong) problems.push(`${path} 有语法错误（${wrong}）`);
  }
  const inline = checkScriptSyntax(tree.text[ENTRY]);
  if (inline) problems.push(inline);
  const page = checkHtml(html, previous);
  if (page) problems.push(page);
  return { html, problems };
}
