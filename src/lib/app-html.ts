import { MAX_HTML } from './limits.ts';

const START = /<!doctype html|<html[\s>]/i;

/** 从模型的整段回复里切出说明文字和网页。围栏和标记都在网页之外，自然被去掉。 */
export function splitReply(text: string): { note: string; html: string } {
  const start = text.search(START);
  if (start < 0) return { note: cleanNote(text), html: '' };
  const body = text.slice(start);
  const end = body.toLowerCase().lastIndexOf('</html>');
  const html = end < 0 ? body.replace(/<\/app_html>[\s\S]*$/i, '') : body.slice(0, end + 7);
  return { note: cleanNote(text.slice(0, start)), html };
}

function cleanNote(raw: string): string {
  return raw
    .replace(/<think>[\s\S]*?(<\/think>|$)/gi, '')
    .replace(/<\/?app_html>?/gi, '')
    .replace(/```[a-z]*/gi, '')
    // 边写边显示时，网页开头可能只到了一半。
    .replace(/<(?:!doctype[^>]*|[a-z_!/]*)$/i, '')
    .trim()
    .slice(0, 400);
}

const EXTERNAL = [
  /<(?:script|img|iframe|audio|video|source|embed)\b[^>]*?\ssrc\s*=\s*["']?\s*(?:https?:)?\/\//i,
  /<link\b[^>]*?\shref\s*=\s*["']?\s*(?:https?:)?\/\//i,
  /@import\s+(?:url\()?\s*["']?\s*(?:https?:)?\/\//i,
  /url\(\s*["']?\s*(?:https?:)?\/\//i,
];

/** 格式检查。返回 null 表示通过，否则返回给用户看的原因。 */
export function checkHtml(html: string, previous?: { html: string; keepsFeatures: boolean }): string | null {
  if (!html.trim()) return '模型没有写出网页代码。';
  if (!/<\/html>\s*$/i.test(html)) return '代码没有写完就断了。';
  if (html.length > MAX_HTML) return '代码太长，超出了单页小工具的范围。';
  if (!/<body[\s>]/i.test(html)) return '代码不完整，缺少页面主体。';
  if (EXTERNAL.some((re) => re.test(html))) return '代码引用了外部网址的资源，在预览里打不开。';
  if (previous?.keepsFeatures && html.length < previous.html.length * 0.6) {
    return '新代码比原来短了很多，可能丢了已有功能。';
  }
  return null;
}
