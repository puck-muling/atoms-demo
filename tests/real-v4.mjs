// 真模型：从真实页面说一句话，等它做完，留下截图、步骤、源码和用量。会花额度，没有用户当次同意不要跑。
// 用法 node tests/real-v4.mjs <网址> <输出目录> <任务.json>
// 任务：[{ "name": "记账", "mode": "标准", "say": ["第一句", "接着改的第二句"] }]，不同任务同时跑，最多 3 个。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { edit, launch, see, settle, startFromHome } from './browser.mjs';

const [base, out, list] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const jobs = JSON.parse(readFileSync(list, 'utf8'));
const { browser, stop } = await launch();
const results = [];

async function play({ name, mode, say, project, cookie }) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  try {
    let count = 0;
    for (const [i, line] of say.entries()) {
      const began = Date.now();
      if (i === 0 && !project) await startFromHome(page, base, line, mode);
      else {
        if (i === 0) {
          await context.setCookie({ name: 'sid', value: cookie, domain: '127.0.0.1', path: '/' });
          await page.goto(`${base}/p/${project}`, { waitUntil: 'networkidle0' });
          await page.waitForSelector('.run');
          count = (await page.$$('.run')).length;
        }
        await edit(page, line);
      }
      await settle(page, count + i + 1, 700_000);
      await new Promise((r) => setTimeout(r, 1200));
      const id = new URL(page.url()).pathname.split('/').pop();
      const view = await page.evaluate(async (p) => (await fetch(`/api/projects/${p}`)).json(), id);
      const run = view.runs.at(-1);
      const sid = (await context.cookies()).find((c) => c.name === 'sid')?.value;
      await see(page, '预览');
      await page.screenshot({ path: join(out, `${name}-${count + i + 1}.png`) });
      const row = {
        name, say: line, mode: mode ?? '标准', project: id, cookie: sid, seconds: Math.round((Date.now() - began) / 1000),
        stage: run.stage, kind: run.kind, version: view.currentVersion, error: run.error, note: run.note || run.reply,
        models: run.models, tokens: run.usage.map((u) => `${u.step}:${u.input}/${u.output}`), title: view.title, features: run.plan?.features,
        steps: run.steps.map((s) => `${s.kind}:${s.state}:${s.target}${s.added || s.removed ? ` +${s.added}-${s.removed}` : ''}${s.note ? ` ${s.note}` : ''} ${s.ms}ms`),
        sources: run.steps.flatMap((s) => s.sources),
        files: view.files && Object.fromEntries(Object.entries(view.files.text).map(([k, v]) => [k, v.length])), images: view.files?.images, errors,
      };
      results.push(row);
      if (view.files) writeFileSync(join(out, `${name}-${count + i + 1}-源码.json`), JSON.stringify(view.files.text, null, 1));
      console.log(name, i + 1, row.stage, `${row.seconds} 秒`, row.error ?? '', '|', row.note);
      if (run.stage !== 'done' && run.stage !== 'replied') break;
    }
  } catch (error) {
    console.log(name, '出错', error.message);
    results.push({ name, error: error.message });
  }
  await context.close().catch(() => {});
}

const queue = [...jobs];
await Promise.all(Array.from({ length: 3 }, async () => { for (let job; (job = queue.shift());) await play(job); }));
writeFileSync(join(out, `结果-${Date.now()}.json`), JSON.stringify(results, null, 1));
stop();
process.exit(0);
