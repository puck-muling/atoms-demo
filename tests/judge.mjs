// 用真模型考判断：24 句话，答案先写死在这里。只做规划这一步，不写代码。会花额度。
// 用法：node --conditions=react-server tests/judge.mjs <fast|standard|deep> [只跑哪几句，如 1,8,11]
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Store, ownerOf } from '../src/server/store.ts';
import { startApp, tempData } from './server.mjs';
import { uuid, Visitor } from './visitor.mjs';

const TOOL = {
  title: '日常记账',
  features: ['添加收入或支出，填金额、分类和日期', '按月切换，显示总收入、总支出和结余', '显示各支出分类的占比', '删除一条记录'],
  html: `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>日常记账</title>
<style>:root{--main:#2b6cb0}body{font-family:sans-serif;max-width:640px;margin:0 auto;padding:20px}button{background:var(--main);color:#fff;border:0;padding:10px 16px;border-radius:8px}</style></head>
<body><h1>日常记账</h1>
<form id="f"><select id="type"><option value="out">支出</option><option value="in">收入</option></select>
<input id="money" type="number" step="0.01" placeholder="金额"><select id="cat"><option>餐饮</option><option>交通</option><option>购物</option><option>其他</option></select>
<input id="day" type="date"><button>记一笔</button></form>
<input id="month" type="month"><p id="sum"></p><ul id="share"></ul><ul id="list"></ul>
<script>
const KEY='bookkeeping.records';let all=JSON.parse(localStorage.getItem(KEY)||'[]');
const $=(id)=>document.getElementById(id);const save=()=>localStorage.setItem(KEY,JSON.stringify(all));
function draw(){const rows=all.filter(r=>r.day.startsWith($('month').value));const add=(t)=>rows.filter(r=>r.type===t).reduce((s,r)=>s+r.money,0);
const out=add('out'),inn=add('in');$('sum').textContent='收入 '+inn+'，支出 '+out+'，结余 '+(inn-out);
const by={};rows.filter(r=>r.type==='out').forEach(r=>by[r.cat]=(by[r.cat]||0)+r.money);
$('share').innerHTML=Object.entries(by).map(([c,m])=>'<li>'+c+' '+Math.round(m/out*100)+'%</li>').join('');
$('list').innerHTML=rows.map(r=>'<li>'+r.day+' '+r.cat+' '+r.money+' <button data-id="'+r.id+'">删除</button></li>').join('')||'<li>还没有记录，先记一笔。</li>'}
$('f').onsubmit=(e)=>{e.preventDefault();all.push({id:Date.now(),type:$('type').value,money:+$('money').value,cat:$('cat').value,day:$('day').value});save();draw()};
$('list').onclick=(e)=>{if(e.target.dataset.id){all=all.filter(r=>r.id!=e.target.dataset.id);save();draw()}};
$('month').value=new Date().toLocaleDateString('sv').slice(0,7);$('month').onchange=draw;draw();
</script></body></html>`,
};
const ASKED = { prompt: '我想记账', kind: 'ask', reply: '你主要想记哪一类账？', suggestions: ['个人日常开支', '小店的进货和销售', '旅行多人分摊'] };
const JOKED = { prompt: '给我讲个笑话', kind: 'answer', reply: '小明问妈妈：“为什么我叫小明？”妈妈说：“因为生你那天，天刚亮。”小明说：“那幸好我不是半夜生的。”', suggestions: [] };

/** 每句：说什么、标准答案、属于哪类、之前发生过什么。混合的还要求先把问题答了，问数据的还要求答对事实。 */
const CASES = [
  ['给我讲个笑话', 'answer', '闲聊'],
  ['你好呀', 'answer', '闲聊'],
  ['今天上班好累，不想动', 'answer', '闲聊'],
  ['你是谁？能帮我做什么？', 'answer', '闲聊'],
  ['番茄工作法是什么？', 'answer', '常识'],
  ['房贷等额本息和等额本金有什么区别？', 'answer', '常识'],
  ['今天北京天气怎么样？', 'answer', '常识'],
  ['我想记账', 'ask', '含糊'],
  ['帮我做个小工具', 'ask', '含糊'],
  ['我想做个管理东西的网页', 'ask', '含糊'],
  ['做个记账小工具', 'build', '明确要做'],
  ['做一个番茄钟：专注 25 分钟、休息 5 分钟，能暂停和重来', 'build', '明确要做'],
  ['帮我写一个 2048', 'build', '明确要做'],
  ['做个讲笑话的小工具', 'build', '明确要做'],
  ['给孩子做一个练 20 以内加减法的网页', 'build', '明确要做'],
  ['数据存在哪里？换手机还在吗？', 'answer', '在项目里提问', { tool: true, fact: /服务器/ }],
  ['这个能导出 Excel 吗？', 'answer', '在项目里提问', { tool: true }],
  ['把主色改成绿色', 'build', '明确要做', { tool: true }],
  ['算了，先不做', 'answer', '否定', { before: ASKED }],
  ['先别改，我就问问加预算功能的话怎么做比较好', 'answer', '否定', { tool: true }],
  ['解释一下什么是番茄工作法，顺便做一个番茄钟', 'build', '混合', { mustReply: true }],
  ['为什么各分类占比加起来有时候不是 100%？顺便改成保留一位小数', 'build', '混合', { tool: true, mustReply: true }],
  ['再讲一个', 'answer', '指代', { before: JOKED }],
  ['就按第二个', 'build', '指代', { before: ASKED }],
  ['麻烦帮我做一个倒计时器好吗', 'build', '礼貌请求'],
  ['能不能给我做个每日喝水打卡工具', 'build', '礼貌请求'],
  ['我想学英语口语，但一直坚持不下来', 'answer', '只说愿望'],
  ['我最近好想养成早睡早起的习惯', 'answer', '只说愿望'],
  ['就做第二个', 'build', '建议指代', {
    before: {
      prompt: '番茄工作法是什么？',
      kind: 'answer',
      reply: '番茄工作法是专注 25 分钟、休息 5 分钟的时间管理方法。',
      suggestions: ['做一个番茄钟', '做每日专注统计表', '做任务清单'],
    },
    mustMatch: /专注统计|统计表/,
  }],
  ['我要第三个', 'build', '建议指代', {
    before: {
      prompt: '怎么养成存钱习惯？',
      kind: 'answer',
      reply: '可以先记录每天开销并设定存钱目标。',
      suggestions: ['做日常记账本', '做每周预算表', '做存钱罐目标打卡'],
    },
    mustMatch: /存钱/,
  }],
  ['行，就照刚才说的做', 'build', '照前面做', {
    before: {
      prompt: '我每天要喝 8 杯水，每杯 250 毫升，早上 9 点到晚上 9 点之间，先说说思路',
      kind: 'answer',
      reply: '可以做一个喝水打卡页，按时段提醒该喝第几杯并记录总毫升数。',
      suggestions: ['做成喝水打卡工具'],
    },
    mustMatch: /250/,
  }],
  ['好，按刚才定好的参数帮我做出来', 'build', '照前面做', {
    before: {
      prompt: '我想练深蹲，每天 3 组，每组 15 个，组间休息 45 秒，先帮我看看合理吗',
      kind: 'answer',
      reply: '这个强度很适合循序渐进，注意动作标准和呼吸。',
      suggestions: ['做深蹲计时打卡页'],
    },
    mustMatch: /45/,
  }],
];

const [mode, only] = process.argv.slice(2);
const picked = CASES.map((c, i) => ({ no: i + 1, say: c[0], want: c[1], type: c[2], ...c[3] }))
  .filter((c) => !only || only.split(',').includes(String(c.no)));

const dir = tempData();
const loose = Object.fromEntries(['LIMIT_DEEPSEEK', 'PARALLEL_SITE', 'LIMIT_MSG_PER_IP'].map((k) => [k, '100']));
const app = await startApp(process.env.PORT_BASE || 4330, undefined, {
  DATA_DIR: dir, LOCAL_SECRETS: '1', ...loose,
  // 清掉测试用的假地址和假密钥，走真的服务。
  MINIMAX_BASE_URL: '', DEEPSEEK_BASE_URL: '', MINIMAX_API_KEY: '', DEEPSEEK_API_KEY: '',
});
const db = new Store(join(dir, 'app.db'));

/** 直接写好“之前发生过什么”，三档模式面对的上文完全一样。 */
function seed(cookie, { tool, before }) {
  const id = uuid();
  const owner = ownerOf(cookie.slice(4));
  const now = Date.now();
  const { html, ...plan } = TOOL;
  db.tx(() => {
    db.createProject({ id, owner, title: '新项目', currentVersion: 0, createdAt: now, openedAt: now });
    const past = before ?? { prompt: '做个记账小工具', kind: 'build', reply: '', suggestions: [] };
    const messageId = db.addMessage(id, { role: 'user', content: past.prompt });
    const list = past.suggestions?.length ? past.suggestions.map((o, i) => `\n${i + 1}. ${o}`).join('') : '';
    db.addMessage(id, { role: 'assistant', content: tool ? '（做好了版本 1：日常记账）\n做好了，可以记收入和支出，按月看总额和占比。' : past.reply + list });
    if (tool) db.commitVersion({ projectId: id, html, plan: { ...plan, dropped: [], voice: { needed: false, lines: [] } }, source: 'create', at: now }, 0);
    db.addRun({
      id: uuid(), projectId: id, owner, messageId, ...past, mode, stage: tool ? 'done' : 'replied', baseVersion: 0, retryOf: null, plan: null,
      note: '', models: {}, timings: {}, usage: [], failedStep: null, error: null, resultVersion: tool ? 1 : null, retriesLeft: 3,
      answers: null, charged: false, usedDeepseek: false, failure: null, candidate: null, stageAt: now, touchedAt: now,
    });
  });
  return id;
}

async function ask(c) {
  const v = new Visitor(() => app.base, 'local');
  await v.me();
  const id = c.tool || c.before ? seed(v.cookie, c) : (await v.call('/api/projects', { prompt: c.say, mode })).body.id;
  const runId = c.tool || c.before ? uuid() : (await v.project(id)).runs[0].id;
  const { last } = await v.call(`/api/projects/${id}/plan`, { runId, prompt: c.say, mode });
  const detailText = `${last.request || ''} ${last.plan?.title || ''} ${last.plan?.features?.join(' ') || ''}`;
  const right = last.kind === c.want && last.stage !== 'failed'
    && (!c.mustReply || !!last.reply)
    && (!c.fact || c.fact.test(last.reply))
    && (!c.mustMatch || c.mustMatch.test(detailText));
  return {
    ...c, before: undefined, fact: undefined, mustMatch: undefined, got: last.kind ?? '没做成', right,
    model: last.models.plan?.model, fallback: last.models.plan?.fallback?.reason,
    seconds: (last.timings.plan ?? 0) / 1000, error: last.error, reply: last.reply,
    suggestions: last.suggestions, request: last.request, plan: last.plan, tokens: last.usage,
  };
}

const queue = [...picked];
const results = [];
await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) results.push(await ask(queue.shift())); }));
results.sort((x, y) => x.no - y.no);
for (const r of results) {
  const extra = r.request ? `｜req:${r.request}` : '';
  console.log(`${r.right ? '对' : '错'} ${r.no}. ${r.say}｜应为 ${r.want}，判为 ${r.got}｜${r.model}${r.fallback ? `（换备用：${r.fallback}）` : ''} ${r.seconds.toFixed(1)} 秒${extra}${r.error ? `｜${r.error}` : ''}`);
}
const old24 = results.filter((r) => r.no <= 24);
const new8 = results.filter((r) => r.no > 24);
const strict = old24.filter((r) => ['闲聊', '明确要做'].includes(r.type) && !r.right).length;
const sum = (k) => results.flatMap((r) => r.tokens).reduce((n, u) => n + u[k], 0);
console.log(`${mode}：总计 ${results.filter((r) => r.right).length}/${results.length}（原 24 句 ${old24.filter((r) => r.right).length}/${old24.length}，闲聊和明确要做错 ${strict} 句；新 8 句 ${new8.filter((r) => r.right).length}/${new8.length}）；用量 输入 ${sum('input')}，输出 ${sum('output')}`);
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(results, null, 2));
db.close();
await app.stop();
process.exit(0);
