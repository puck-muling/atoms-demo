// 深度思考模式接近 8 分钟时，连接会不会断。默认约 7 分 40 秒，用 LONG_MS 可以改短。
import { startApp, startMock, tempData } from './server.mjs';

const mock = startMock(4397);
const app = await startApp(4314, mock.url, { DATA_DIR: tempData() });
const headers = { 'content-type': 'application/json' };
const post = (path, body) => fetch(app.base + path, { method: 'POST', headers, body: JSON.stringify(body) });
const opened = await post('/api/projects', { prompt: '做一个计数器 场景:久想', mode: 'deep' });
headers.cookie = opened.headers.get('set-cookie').split(';')[0];
const { id } = await opened.json();
const { runs } = await (await fetch(`${app.base}/api/projects/${id}`, { headers })).json();
const runId = runs[0].id;
await (await post(`/api/projects/${id}/plan`, { runId, mode: 'deep' })).text();

const began = Date.now();
let last = began, gap = 0, chunks = 0, text = '';
for await (const chunk of (await post(`/api/projects/${id}/code`, { runId })).body) {
  gap = Math.max(gap, Date.now() - last); last = Date.now(); chunks++;
  text += Buffer.from(chunk);
}
const run = JSON.parse(text.trim().split('\n').at(-1)).run;
console.log(`连接保持 ${((Date.now() - began) / 1000).toFixed(0)} 秒，收到 ${chunks} 段，最长间隔 ${gap} 毫秒，结果 ${run.stage}，模型 ${run.models.code.model}`, run.error ?? '');
await app.stop(); mock.stop();
process.exit(run.stage === 'trial' ? 0 : 1);
