// 本地假模型：按需求里的“场景:xx”返回指定的结果，用来测失败、超时和隔离，不花钱。
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';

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
/** 第四版：用工具写成的多文件计数器。图片和搜索也有假的。 */
const FILES = (picture, color) => ({
  'index.html': `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width"><title>计数器</title><link rel="stylesheet" href="styles/main.css"></head>
<body>
<h1>计数器</h1>${picture ? '\n<img id="pic" src="assets/sunrise.jpg" alt="日出">' : ''}
<p id="n">0</p><button id="add">加一</button>
<script src="scripts/store.js"></script>
<script src="scripts/app.js"></script>
</body>
</html>`,
  'styles/main.css': `body { font-family: sans-serif; padding: 24px;${picture ? ' background: url("../assets/sunrise.jpg") center / cover;' : ''} }\nbutton { padding: 12px 20px; color: ${color}; }\n#pic { width: 160px; }\n`,
  'scripts/store.js': `// 记在 localStorage，"</script>" 写在字符串里也不会断。\nconst read = () => Number(localStorage.getItem('n') || 0);\nconst save = (n) => localStorage.setItem('n', n);\nconst tag = '</script>';\n`,
  'scripts/app.js': `let n = read();\nconst show = () => { document.getElementById('n').textContent = n; };\ndocument.getElementById('add').addEventListener('click', () => { n++; save(n); show(); });\nshow();\n`,
});
const use = (name, args = {}) => ({ name, args });
const writeAll = (files) => Object.entries(files).map(([path, content]) => use('write_file', { path, content }));
/** 这一轮要调哪些工具、说什么。 */
function toolTurn(scene, turn, isEdit) {
  const paint = use('generate_image', { prompt: '海边日出', path: 'assets/sunrise.jpg', ratio: '16:9' });
  if (isEdit && ['多文件', '图文', '工具慢'].includes(scene)) {
    return [
      { calls: [use('list_files'), use('read_file', { path: 'styles/main.css' })] },
      { calls: [use('edit_file', { path: 'styles/main.css', old_text: 'padding: 12px 20px;', new_text: 'padding: 12px 20px; font-size: 20px;' }), use('run_check')] },
      { text: '按钮放大了。' },
    ][Math.min(turn, 2)];
  }
  const files = FILES(scene === '图文', 'black');
  return {
    多文件: [{ calls: writeAll(files) }, { calls: [use('run_check')] }, { text: '做好了一个计数器。' }],
    工具慢: [{ calls: writeAll(files) }, { calls: [use('run_check')] }, { text: '做好了一个计数器。' }],
    图文: [{ calls: [paint] }, { calls: writeAll(files) }, { calls: [use('run_check')] }, { text: '做好了，背景是刚画的日出。' }],
    先错后对: [{ calls: writeAll({ ...files, 'scripts/app.js': 'let n = ;' }) }, { calls: [use('run_check')] }, { calls: writeAll({ 'scripts/app.js': files['scripts/app.js'] }) }, { text: '做好了一个计数器。' }],
    修文件: [{ calls: writeAll({ ...files, 'scripts/app.js': `${files['scripts/app.js']}missingFunction();` }) }, { text: '做好了一个计数器。' }],
  }[scene]?.[turn] ?? null;
}
const PICTURE = JSON.stringify({ kind: 'image', title: '海边日出', reply: '海边日出，远处有一条小船。', images: [{ prompt: '海边日出，真实照片', name: 'sunrise', ratio: '16:9' }] });
const JPEG = readFileSync(new URL('./sunrise.jpg', import.meta.url)).toString('base64');

const ANSWER = JSON.stringify({ kind: 'answer', reply: '小明问：<b>为什么</b>？\n因为所以。', suggestions: ['做个讲笑话的小工具', '再讲一个 场景:闲聊'] });
const ASK = JSON.stringify({ kind: 'ask', question: '主要记哪一类？', options: ['日常开支', '生意进出'] });
/** 判断的结果。没写场景就当成要做。 */
const verdict = (scene, vendor, isEdit) => {
  if (scene === '闲聊') return ANSWER;
  if (['画图', '画图慢', '画不成', '画不明'].includes(scene)) return PICTURE;
  if (scene === '查一下') return JSON.stringify({ kind: 'answer', reply: '今天青岛大约 07:08 日出。', suggestions: [] });
  if (scene === '反问' || (scene === '连问' && vendor === 'deepseek')) return ASK;
  if (scene === '缺种类' && vendor === 'deepseek') return plan(isEdit).replace('"kind":"build",', '');
  if (scene === '边答边做') return plan(isEdit).replace('"reply":""', '"reply":"先回答你：可以。"');
  return plan(isEdit);
};

/** 生图请求里看不出场景，记住最近一次规划说的是哪种。 */
let mood = '';
let fixes = 0;

createServer(async (req, res) => {
  if (req.method !== 'POST') return res.writeHead(405).end();
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if (!raw.trim()) return res.writeHead(400).end();
  const body = JSON.parse(raw);
  if (req.url === '/v1/images/generations' || req.url === '/v1/tools/search') {
    console.log(JSON.stringify({ at: Date.now(), url: req.url, model: '', planning: false, scene: '', user: body.prompt ?? body.query }));
    const reply = (status, data) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    if (req.url === '/v1/tools/search') return reply(200, { results: [{ title: '青岛日出日落时间', url: 'https://example.com/qingdao', summary: '12 月 29 日 日出 07:08', date: '2026-12-29T08:00:00+08:00' }] });
    if (process.env.SLOW_IMAGE) await sleep(Number(process.env.SLOW_IMAGE));
    if (mood === '画不成') return reply(422, {});
    if (mood === '画不明') return res.destroy();
    if (mood === '画图慢') await sleep(3000);
    return reply(200, { data: [{ b64_json: JPEG, size: '320x181' }], usage: { generated_images: 1 } });
  }
  const anthropic = req.url.startsWith('/anthropic');
  const vendor = body.model.startsWith('MiniMax') ? 'minimax' : 'deepseek';
  const system = anthropic ? body.system : body.messages.find((m) => m.role === 'system').content;
  const user = body.messages.find((m) => m.role === 'user').content;
  const turn = body.messages.filter((m) => m.role === 'assistant').length;
  const planning = system.includes('产品规划师');
  const repairing = user.includes('【试运行问题】');
  const ask = user.slice(Math.max(...['【用户现在说】', '【用户的要求】', '【用户的回答】', '【用户原话】'].map((m) => user.lastIndexOf(m))));
  const scene = ask.match(/场景:([^\s，。\n]+)/)?.[1] ?? '';
  console.log(JSON.stringify({ at: Date.now(), model: body.model, planning, repairing, scene, user: user.replace(/【当前代码】[\s\S]*?<\/html>/, '【当前代码】…') }));

  if (scene.startsWith('画')) mood = scene;

  // 和真的一样：开着思考又带工具时，之前哪一轮的思考没带回来就拒收。
  const thinks = !anthropic && body.thinking?.type === 'enabled';
  if (thinks && body.tools && body.messages.some((m) => m.role === 'assistant' && typeof m.reasoning_content !== 'string')) return res.writeHead(400).end('{}');
  if (scene === '限流' && vendor === 'deepseek') return res.writeHead(429).end('{}');
  if (scene === '深度限流' && vendor === 'minimax') return res.writeHead(429).end('{}');
  if (scene === '余额' && vendor === 'deepseek') return res.writeHead(402).end('{}');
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
  if (thinks) for (let i = 0; i < 3; i++) { send({ choices: [{ delta: { reasoning_content: '想' } }] }); await sleep(30); }
  if (scene === '断流' && !planning) { text('<app_html>\n<!DOCTYPE html><html><body>写到一半'); await sleep(100); return res.destroy(); }

  // 工具调用：一段一段地写参数，和真模型一样。
  const isEdit = user.includes('这是在已有网页上修改') || user.includes('【当前代码】');
  const step = planning ? (scene === '查一下' && turn === 0 ? { calls: [use('web_search', { query: '青岛 日出时间' })] } : null)
    : repairing && scene === '修文件' ? [{ calls: [use('read_file', { path: 'scripts/app.js' })] }, { calls: [use('edit_file', { path: 'scripts/app.js', old_text: 'missingFunction();', new_text: '' })] }, { text: '修好了。' }][turn]
      : toolTurn(scene, turn, isEdit);
  if (step) {
    if (step.text) text(step.text);
    for (const [index, call] of (step.calls ?? []).entries()) {
      const args = JSON.stringify(call.args);
      const id = `call_${Date.now()}_${index}`;
      if (anthropic) send({ type: 'content_block_start', index: index + 1, content_block: { type: 'tool_use', id, name: call.name, input: {} } });
      else send({ choices: [{ delta: { tool_calls: [{ index, id, type: 'function', function: { name: call.name, arguments: '' } }] } }] });
      for (let i = 0; i < args.length; i += 40) {
        const piece = args.slice(i, i + 40);
        send(anthropic ? { type: 'content_block_delta', index: index + 1, delta: { type: 'input_json_delta', partial_json: piece } }
          : { choices: [{ delta: { tool_calls: [{ index, function: { arguments: piece } }] } }] });
        await sleep(scene === '工具慢' ? 120 : 4);
      }
    }
    if (anthropic) send({ type: 'message_delta', delta: { stop_reason: step.calls ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 9 } });
    else { send({ choices: [{ delta: {}, finish_reason: step.calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 9 } }); res.write('data: [DONE]\n\n'); }
    return res.end();
  }

  let html = scene === '修好'
    ? (repairing ? COUNTER : PAGES['报错'])
    : scene === '修的时候慢'
      ? (repairing ? COUNTER : PAGES['报错'])
      : (PAGES[scene] ?? COUNTER);
  // 每次改、每次修都真的动了东西，哪怕没改好。
  if (!planning && isEdit && html.includes('</body>')) html = html.replace('</body>', `<!-- 第 ${++fixes} 次改 --></body>`);
  const reply = planning ? '```json\n' + verdict(scene, vendor, isEdit) + '\n```' : '做好了一个计数器。\n\n<app_html>\n```html\n' + html + '\n```\n</app_html>';
  const slowChunk = (scene === '慢' && !planning) || (scene === '修的时候慢' && repairing) || (scene === '想很久' && planning);
  for (let i = 0; i < reply.length; i += 40) { text(reply.slice(i, i + 40)); await sleep(slowChunk ? 400 : 8); }
  if (anthropic) send({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 99 } });
  else { send({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 99 } }); res.write('data: [DONE]\n\n'); }
  res.end();
}).listen(Number(process.env.MOCK_PORT || 4399), '127.0.0.1');
