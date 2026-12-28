/** 存下来就能用的网页：版本里存的就是模型写的原文，没有隔离用的代码，只补上缺少的编码和手机宽度声明。 */
export function standalone(html: string): string {
  const missing = [
    /<meta[^>]+charset/i.test(html.slice(0, 2048)) ? '' : '<meta charset="utf-8">',
    /<meta[^>]+name\s*=\s*["']?viewport/i.test(html) ? '' : '<meta name="viewport" content="width=device-width, initial-scale=1">',
  ].join('');
  if (!missing) return html;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (head) => head + missing);
  return html.replace(/<html[^>]*>/i, (tag) => `${tag}<head>${missing}</head>`);
}

export const fileName = (title: string) =>
  `${title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '') || '小工具'}.html`;

export function download(title: string, html: string): void {
  const url = URL.createObjectURL(new Blob([standalone(html)], { type: 'text/html;charset=utf-8' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: fileName(title) });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
