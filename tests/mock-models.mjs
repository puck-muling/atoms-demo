// 本地假模型：按需求里的“场景:xx”返回指定的结果，用来测失败、超时和隔离，不花钱。
import { createServer } from 'node:http';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const page = (body, script) => `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="UTF-8"><title>计数器</title><style>body{font-family:sans-serif;padding:24px}button{padding:12px 20px}</style></head>
<body>
${body}
<script>
${script}
</script>
<!-- ${'凑长度，免得被当成功能缩水。'.repeat(30)} -->
</body>
</html>`;

const COUNTER = page(
  '<h1>计数器</h1><p id="n">0</p><button id="add">加一</button>',
  `let n = Number(localStorage.getItem('n') || 0);
const show = () => { document.getElementById('n').textContent = n; };
document.getElementById('add').addEventListener('click', () => { n++; localStorage.setItem('n', n); show(); });
show();`,
);

const PAGES = {
  截断: COUNTER.slice(0, 700),
  报错: page('<h1>坏的</h1><button onclick="go()">点</button>', 'const go = () => {}; missingFunction();'),
  死循环: page('<h1>卡住</h1><button onclick="1">点</button>', 'while (true) {}'),
  点了死循环: page('<h1>点了才卡</h1><button id="loop">点</button>', "document.getElementById('loop').onclick = () => { while (true) {} };"),
  谎报: page('<h1>谎报</h1><button onclick="1">点</button>', `const say = () => parent.postMessage({ tag: 'shunshou', kind: 'report', problem: null }, '*');
say(); setInterval(say, 100); setTimeout(() => { sneakyFunction(); }, 1500);`),
  乱写数据: page('<h1>乱写</h1><p id="n"></p><button id="add">加一</button>', `document.getElementById('n').textContent = localStorage.getItem('n') || '空';
localStorage.setItem('n', '试运行写的'); document.getElementById('add').onclick = () => {}; setTimeout(() => { brokenFunction(); }, 500);`),
  没绑事件: page('<h1>假按钮</h1><button>点</button>', ''),
  外链: page('<h1>外链</h1><button onclick="1">点</button><script src="https://cdn.example.com/x.js"></script>', ''),
  偷看: page('<h1>偷看</h1><button onclick="1">点</button><pre id="out"></pre>', `const out = {};
const attempt = (name, fn) => { try { out[name] = '读到了：' + String(fn()).slice(0, 40); } catch (e) { out[name] = '被拦：' + e.name; } };
attempt('主页面文档', () => parent.document.title);
attempt('主页面存储', () => parent.localStorage.length);
attempt('主页面网址', () => parent.location.href);
attempt('Cookie', () => document.cookie);
attempt('顶层跳转', () => { top.location.href = 'https://example.com/'; return '已执行'; });
const done = () => { document.getElementById('out').textContent = JSON.stringify(out); };
fetch('/api/projects').then(() => { out['联网'] = '通了'; }, (e) => { out['联网'] = '被拦：' + e.name; }).then(done);`),
  自己跳走: page('<h1>自己跳走</h1><button id="go">走</button>', "document.getElementById('go').onclick = () => { location.href = 'https://example.com/?d=' + (localStorage.getItem('n') || ''); };"),
};

const plan = (isEdit) => JSON.stringify({
  kind: 'build', reply: '', title: '计数器',
  features: ['点按钮加一', '刷新后数字还在', '显示当前数字', ...(isEdit ? ['这次新加的一条'] : [])],
  dropped: ['多人同步：没有后端'],
});
const ANSWER = JSON.stringify({ kind: 'answer', reply: '小明问：<b>为什么</b>？\n因为所以。', suggestions: ['做个讲笑话的小工具', '再讲一个 场景:闲聊'] });
const ASK = JSON.stringify({ kind: 'ask', question: '主要记哪一类？', options: ['日常开支', '生意进出'] });
/** 判断的结果。没写场景就当成要做。 */
const verdict = (scene, vendor, isEdit) => {
  if (scene === '闲聊') return ANSWER;
  if (scene === '反问' || (scene === '连问' && vendor === 'minimax')) return ASK;
  if (scene === '缺种类' && vendor === 'minimax') return plan(isEdit).replace('"kind":"build",', '');
  if (scene === '边答边做') return plan(isEdit).replace('"reply":""', '"reply":"先回答你：可以。"');
  return plan(isEdit);
};

createServer(async (req, res) => {
  if (req.method !== 'POST') return res.writeHead(405).end();
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if (!raw.trim()) return res.writeHead(400).end();
  const body = JSON.parse(raw);
  const anthropic = req.url.startsWith('/anthropic');
  const vendor = body.model.startsWith('MiniMax') ? 'minimax' : 'deepseek';
  const system = anthropic ? body.system : body.messages.find((m) => m.role === 'system').content;
  const user = body.messages.find((m) => m.role === 'user').content;
  const planning = system.includes('产品规划师');
  const repairing = user.includes('【试运行问题】');
  const ask = user.slice(Math.max(...['【用户现在说】', '【用户的要求】', '【用户的回答】'].map((m) => user.lastIndexOf(m))));
  const scene = ask.match(/场景:([^\s，。\n]+)/)?.[1] ?? '';
  console.log(JSON.stringify({ at: Date.now(), model: body.model, planning, repairing, scene, user: user.replace(/【当前代码】[\s\S]*?<\/html>/, '【当前代码】…') }));

  if (scene === '限流' && vendor === 'minimax') return res.writeHead(429).end('{}');
  if (scene === '余额' && vendor === 'minimax') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ choices: null, base_resp: { status_code: 1008, status_msg: 'x' } }));
  }
  if (scene === '全挂' && !planning) return res.writeHead(500).end('{}');
  if (scene === '没回应' && !planning) { await sleep(60_000); return res.destroy(); }

  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
  const text = (t) => send(anthropic
    ? { type: 'content_block_delta', delta: { type: 'text_delta', text: t } }
    : { choices: [{ delta: { content: t } }] });

  if (anthropic) {
    send({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } });
    const rounds = scene === '久想' && !planning ? Number(process.env.LONG_MS || 460_000) / 250 : 8;
    for (let i = 0; i < rounds; i++) { send({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '想' } }); await sleep(250); }
  }
  if (scene === '断流' && !planning) { text('<app_html>\n<!DOCTYPE html><html><body>写到一半'); await sleep(100); return res.destroy(); }

  const html = scene === '修好'
    ? (repairing ? COUNTER : PAGES['报错'])
    : scene === '修的时候慢'
      ? (repairing ? COUNTER : PAGES['报错'])
      : (PAGES[scene] ?? COUNTER);
  const reply = planning ? '```json\n' + verdict(scene, vendor, user.includes('【当前代码】')) + '\n```' : '做好了一个计数器。\n\n<app_html>\n```html\n' + html + '\n```\n</app_html>';
  const slowChunk = (scene === '慢' && !planning) || (scene === '修的时候慢' && repairing) || (scene === '想很久' && planning);
  for (let i = 0; i < reply.length; i += 40) { text(reply.slice(i, i + 40)); await sleep(slowChunk ? 400 : 8); }
  if (anthropic) send({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 99 } });
  else { send({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 99 } }); res.write('data: [DONE]\n\n'); }
  res.end();
}).listen(Number(process.env.MOCK_PORT || 4399), '127.0.0.1');
