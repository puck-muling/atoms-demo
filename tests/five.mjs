// 用真模型在真实页面上走五句话，会花额度。用法：node tests/five.mjs <网址> <输出目录>
import { mkdirSync, writeFileSync } from 'node:fs';
import { edit, launch, liveFrame, settle, startFromHome } from './browser.mjs';

const [base, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const { browser, stop } = await launch();
const errors = [];
const lines = [];
const note = (line) => { console.log(line); lines.push(line); };
const state = (page) => page.evaluate(async () => {
  const p = await (await fetch(`/api${location.pathname.replace('/p/', '/projects/')}`)).json();
  const r = p.runs.at(-1);
  return { version: p.currentVersion, html: p.html, saved: p.saved, kind: r.kind, reply: r.reply, picks: r.suggestions, plan: r.plan, models: r.models, timings: r.timings, error: r.error };
});
async function say(page, n, words, count) {
  await settle(page, count, 5 * 60_000);
  const s = await state(page);
  const use = Object.values(s.models).map((m) => m.fallback ? `${m.model}（换备用：${m.fallback.reason}）` : m.model);
  note(`${n}. “${words}” → ${s.kind}，版本 ${s.version}，${(Object.values(s.timings).reduce((a, b) => a + b, 0) / 1000).toFixed(1)} 秒，${[...new Set(use)].join('、')}`);
  if (s.reply) note(`   回复：${s.reply}`);
  if (s.picks.length) note(`   按钮：${s.picks.join(' / ')}`);
  if (s.plan) note(`   清单：${s.plan.features.join('；')}${s.plan.dropped.length ? `｜没做：${s.plan.dropped.join('；')}` : ''}`);
  if (s.error) note(`   没做成：${s.error}`);
  await page.screenshot({ path: `${out}/${n}.png` });
  return s;
}

const context = await browser.createBrowserContext();
const pages = await Promise.all(['给我讲个笑话', '番茄工作法是什么？', '我想记账', '做个记账小工具'].map(async (words, i) => {
  // 同一个访客一次只能做一件，所以每句用一个新访客。
  const page = await (await browser.createBrowserContext()).newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await startFromHome(page, base, words);
  return { page, words, n: i + 1 };
}));
let tool;
for (const { page, words, n } of pages) tool = { page, s: await say(page, n, words, 1) };
await edit(tool.page, '数据存在哪');
const asked = await say(tool.page, 5, '数据存在哪（在记账项目里）', 2);
note(`   提问前版本 ${tool.s.version}，提问后版本 ${asked.version}`);
if (tool.s.html) {
  writeFileSync(`${out}/记账.html`, tool.s.html);
  await liveFrame(tool.page);
}
const { cookies } = await (await tool.page.createCDPSession()).send('Network.getCookies');
writeFileSync(`${out}/session.json`, JSON.stringify({ url: tool.page.url(), cookies }));
note(`主页面报错 ${errors.length} ${errors.join('\n')}`);
writeFileSync(`${out}/结果.txt`, lines.join('\n'));
await context.close();
stop();
process.exit(0);
