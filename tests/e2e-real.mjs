// 用真模型走一遍真实界面，会花额度。用法：node tests/e2e-real.mjs <网址> <输出目录> <模式> <需求> [修改要求...]
import { mkdirSync, writeFileSync } from 'node:fs';
import { edit, launch, liveFrame, settle, startFromHome } from './browser.mjs';

const [base, out, mode, prompt, ...edits] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const { browser, stop } = await launch();
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
const LIMIT = 18 * 60_000;

await startFromHome(page, base, prompt, mode);
console.log('项目', page.url());
for (let n = 1; n <= edits.length + 1; n++) {
  if (n > 1) await edit(page, edits[n - 2]);
  const began = Date.now();
  setTimeout(() => page.screenshot({ path: `${out}/${n}-进行中.png` }).catch(() => {}), 9000);
  const card = await settle(page, n, LIMIT);
  console.log(`\n===== 第 ${n} 次，${((Date.now() - began) / 1000).toFixed(1)} 秒 =====\n${card}`);
  const project = await page.evaluate(() => fetch('/api/projects/' + location.pathname.split('/').pop()).then((r) => r.json()));
  if (project.html) writeFileSync(`${out}/v${project.currentVersion}-第${n}次.html`, project.html);
  writeFileSync(`${out}/runs.json`, JSON.stringify(project.runs, null, 2));
  if (project.html) await liveFrame(page);
  await page.screenshot({ path: `${out}/${n}-完成.png` });
}
console.log('主页面报错', errors.length, errors.join('\n'));
stop();
process.exit(0);
