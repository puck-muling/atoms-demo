import 'server-only';
import { dataBytes, readAppData } from '../lib/app-data.ts';
import { copyTree, emptyTree, ENTRY, sourceSize, type Tree } from '../lib/files.ts';
import {
  KEEP_DAYS, MAX_APP_DATA, MAX_EDITABLE_HTML, MAX_PROJECTS, MAX_PROMPT, MAX_REPAIRS, MAX_RETRIES, MAX_ROUNDS, MAX_RUN_SEARCHES, MAX_SITE_PROJECTS,
} from '../lib/limits.ts';
import { modeOf } from '../lib/modes.ts';
import type {
  CandidateMark, ModeId, ProjectSummary, ProjectView, RunView, SavedData, StepId, TrialFailure, TrialResult, Verdict,
} from '../lib/types.ts';
import { conversation, work } from './agent.ts';
import { checkTree } from './check.ts';
import { HttpError, logError } from './errors.ts';
import { readImage, removeImage, sweepImages } from './images.ts';
import { Cancelled } from './models.ts';
import { painted } from './picture.ts';
import { justDrawing, parsePlan } from './plan.ts';
import { codeMessages, planMessages, repairMessages, type Asked } from './prompts.ts';
import { parallelCaps, quota, type Who } from './quota.ts';
import { refusalText } from './refusal.ts';
import { BUSY, INTERRUPTED, isStale } from './runs.ts';
import { newCandidate, ownerOf, store, type Project, type Run, type Version } from './store.ts';
import { CodeError, isKnown, NoBackup, Talker, type Emit } from './talk.ts';
import { beginStep, listing, picture, SEARCH, useTool, type Desk } from './tools.ts';

const DAY = 86_400_000;
/** 开始后这么久以内才修第二次，不让用户一直等。 */
const REPAIR_AGAIN_MS = 5 * 60_000;

// ---------- 读 ----------

/** 一次任务结束时记一行日志：只有编号、模型、用时、用量和没做成的类型，不记任何原文，也不记访客和 IP。 */
function log(run: Run): void {
  const models = Object.fromEntries(Object.entries(run.models).map(([k, v]) => [k, v.fallback ? `${v.fallback.from}>${v.model}` : v.model]));
  console.log(JSON.stringify({
    at: new Date().toISOString(), run: run.id.slice(0, 8), mode: run.mode, kind: run.kind ?? undefined, stage: run.stage,
    failedStep: run.failedStep ?? undefined, failure: run.failure ?? undefined,
    models, ms: run.timings, tokens: run.usage.map((u) => `${u.model}:${u.input}/${u.output}`),
  }));
}

function settled(id: string): RunView {
  const run = store().getRun(id)!;
  log(run);
  return view(run);
}

const view = (run: Run): RunView => {
  const {
    projectId: _p, owner: _o, messageId: _m, answers: _a, charged: _ch, usedDeepseek: _d, failure: _f,
    candidate: _c, repairStarted: _rs, repairKind: _rk, repairError: _re, stageAt: _s, touchedAt: _t,
    root: _ro, startedAt: _sa, images: _i, rounds: _r, repairs: _rp, ...rest
  } = run;
  return { ...rest, steps: store().stepsOf(run.id) };
};

/** 不是本人的项目，和不存在一样回答，不透露它存在。 */
export function projectOf(id: string, who: Who): Project {
  const project = store().getProject(id);
  if (!project || project.owner !== ownerOf(who.visitor)) throw new HttpError(404, '找不到这个项目。');
  return project;
}

/** 太久没动静的任务已经让出名额，先标成中断，不能再接着做。 */
const liveRuns = (projectId: string): Run[] => store().listRuns(projectId).map((run) =>
  isStale(run) ? store().updateRun(run.id, { stage: 'interrupted', error: INTERRUPTED, failure: '太久没有动静' }) : run);

function runOf(projectId: string, runId: string): Run {
  const run = liveRuns(projectId).find((r) => r.id === runId);
  if (!run) throw new HttpError(404, '找不到这次任务。');
  return run;
}

export function getProject(id: string, who: Who): ProjectView {
  const project = projectOf(id, who);
  const version = store().getVersion(id, project.currentVersion);
  return {
    id,
    title: project.title,
    currentVersion: project.currentVersion,
    html: version?.html ?? null,
    files: version?.tree ?? null,
    saved: store().getData(id),
    runs: liveRuns(id).map(view),
  };
}

/** 用户打开了这个项目，保留期重新算。 */
export function openProject(id: string, who: Who): ProjectView {
  const project = getProject(id, who);
  store().openedNow(id);
  return project;
}

export const listProjects = (who: Who): ProjectSummary[] => store().listProjects(ownerOf(who.visitor));

export function deleteProject(id: string, who: Who): void {
  projectOf(id, who);
  if (liveRuns(id).some((r) => BUSY.includes(r.stage))) throw new HttpError(409, '这个项目正在做，做完再删。');
  const images = store().imagesOf(id);
  store().deleteProject(id);
  images.forEach((i) => removeImage(i.id));
}

/** 只有作者能看自己项目里的图片。 */
export function projectImage(id: string, who: Who, image: string): { bytes: Buffer; mime: string } {
  projectOf(id, who);
  const row = store().getImage(image);
  const bytes = row?.projectId === id ? readImage(image, row.mime) : null;
  if (!row || !bytes) throw new HttpError(404, '找不到这张图片。');
  return { bytes, mime: row.mime };
}

/** 拿着有效分享链接的人，只能看那个版本里用到的图片。撤销后就取不到了。 */
export function sharedImage(token: string, image: string): { bytes: Buffer; mime: string } {
  const shared = store().sharedVersion(token);
  const row = shared && Object.values(shared.files.images).includes(image) ? store().getImage(image) : null;
  const bytes = row && readImage(image, row.mime);
  if (!row || !bytes) throw new HttpError(404, '链接已撤销或不存在。');
  return { bytes, mime: row.mime };
}

// ---------- 新建 ----------

function cleanPrompt(raw: unknown): string {
  const prompt = typeof raw === 'string' ? raw.trim() : '';
  if (!prompt) throw new HttpError(400, '先写一句话。');
  if (prompt.length > MAX_PROMPT) throw new HttpError(400, `最多写 ${MAX_PROMPT} 个字。`);
  return prompt;
}

type Fresh = Pick<Run, 'id' | 'projectId' | 'owner' | 'prompt' | 'mode' | 'baseVersion' | 'messageId'> & Partial<Run>;
function newRun(input: Fresh): Run {
  const now = Date.now();
  return {
    stage: 'queued', kind: null, reply: '', suggestions: [], retryOf: null, request: '', plan: null, note: '', models: {}, timings: {}, usage: [],
    failedStep: null, error: null, resultVersion: null, retriesLeft: MAX_RETRIES,
    answers: null, charged: false, usedDeepseek: modeOf(input.mode).model === 'deepseek-flash', failure: null,
    candidate: null, root: input.id, startedAt: now, images: [], rounds: 0, repairs: 0, repaired: false, repairStarted: false, repairKind: null, repairError: null, stageAt: now, touchedAt: now, ...input,
  };
}

/** 每条消息都从这里进：先看有没有空位，再扣消息次数。被拦下的不扣，所以不用退。要放在 tx 里。 */
function admit(who: Who, cost: { message: boolean; deepseek: boolean }): void {
  const active = store().activeRuns();
  const caps = parallelCaps();
  if (active.filter((r) => r.owner === ownerOf(who.visitor)).length >= caps.visitor) {
    throw new HttpError(409, '你有一个任务正在做，等它做完再发。');
  }
  if (active.length >= caps.site) throw new HttpError(409, '现在做的人有点多，过一会儿再试。');
  const refused = quota().charge(who, cost);
  if (refused) throw new HttpError(429, refusalText(refused));
}

/** 存得下才能新建。先清过期的，再清只聊过天的；做出过小工具的不会替用户删。 */
function makeRoom(owner: string): void {
  const now = Date.now();
  if (store().dropUnopened(now - KEEP_DAYS * DAY)) sweepImages((id) => !!store().getImage(id));
  if (store().countProjects(owner) >= MAX_PROJECTS && !store().dropEmptiest(now, owner)) {
    throw new HttpError(409, `每人最多存 ${MAX_PROJECTS} 个项目，先在首页删掉一个不用的。`);
  }
  if (store().countProjects() >= MAX_SITE_PROJECTS && !store().dropEmptiest(now - DAY)) {
    throw new HttpError(409, '全站存的项目满了，过几天再来试试。');
  }
}

export function createProject(rawPrompt: unknown, mode: ModeId, who: Who): string {
  const prompt = cleanPrompt(rawPrompt);
  const owner = ownerOf(who.visitor);
  const id = crypto.randomUUID();
  const now = Date.now();
  store().tx(() => {
    makeRoom(owner);
    admit(who, { message: true, deepseek: modeOf(mode).model === 'deepseek-flash' });
    store().createProject({ id, owner, title: prompt.split('\n')[0].slice(0, 20), currentVersion: 0, createdAt: now, openedAt: now });
    const messageId = store().addMessage(id, { role: 'user', content: prompt });
    store().addRun(newRun({ id: crypto.randomUUID(), projectId: id, owner, prompt, mode, baseVersion: 0, messageId }));
  });
  return id;
}

export type StartInput = { runId: string; prompt?: unknown; retryOf?: string; mode: ModeId };

/** 登记一次任务。编号已经存在时直接返回原来那次，不会再建一次。 */
const openRun = (projectId: string, input: StartInput, who: Who): Run => store().tx(() => {
  const project = projectOf(projectId, who);
  const runs = liveRuns(projectId);
  const existing = runs.find((r) => r.id === input.runId);
  if (existing) return existing;
  if (store().getRun(input.runId)) throw new HttpError(404, '找不到这次任务。');

  const basics = { id: input.runId, projectId, owner: project.owner, mode: input.mode, baseVersion: project.currentVersion };
  const deepseek = modeOf(input.mode).model === 'deepseek-flash';
  let run: Run;
  if (input.retryOf) {
    const old = runs.find((r) => r.id === input.retryOf);
    if (!old || (old.stage !== 'failed' && old.stage !== 'interrupted')) throw new HttpError(409, '这次任务不需要重试。');
    // 每次失败只能接着重试一次，总数有上限，免费重试不会变成无限次。
    if (runs.some((r) => r.retryOf === old.id)) throw new HttpError(409, '这次任务已经重试过了。');
    if (old.retriesLeft <= 0) throw new HttpError(429, '这次不能再重试了，换个说法重新提一次要求。');
    run = newRun({
      ...basics, prompt: old.prompt, messageId: old.messageId, answers: old.answers, charged: old.charged,
      retryOf: old.id, root: old.root, retriesLeft: old.retriesLeft - 1,
      // 规划已经做好、版本也没变过，就不再花钱重做一遍。
      ...(old.plan && old.baseVersion === project.currentVersion && {
        kind: old.kind, reply: old.reply, request: old.request ?? '', plan: old.plan, images: old.images, models: { plan: old.models.plan }, timings: { plan: old.timings.plan },
      }),
    });
    admit(who, { message: false, deepseek });
  } else {
    const prompt = cleanPrompt(input.prompt);
    admit(who, { message: true, deepseek });
    const last = runs.at(-1);
    // 上一条是反问，这条就是在回答它。回答后没做成、换个说法再提，也还是在回答同一个问题。
    const answers = last?.stage === 'replied' ? (last.kind === 'ask' ? last.id : null)
      : last && last.stage !== 'done' ? last.answers : null;
    run = newRun({ ...basics, prompt, answers, messageId: store().addMessage(projectId, { role: 'user', content: prompt }) });
    store().openedNow(projectId);
  }
  store().addRun(run);
  return run;
});

/** ModelError、PlanError 和 CodeError 的文字都是程序生成的，可以直接进日志。 */
function failRun(run: Run, step: StepId, error: unknown): void {
  const from = step === 'plan' ? 'planning' : step === 'repair' ? 'repairing' : 'coding';
  if (error instanceof Cancelled) {
    store().advance(run.id, from, { stage: 'interrupted', failedStep: step, error: INTERRUPTED, failure: '页面断开' });
    return;
  }
  if (error instanceof NoBackup) {
    store().advance(run.id, from, { stage: 'failed', failedStep: step, error: error.message, failure: '备用模型次数用完' });
    return;
  }
  const known = isKnown(error);
  if (!known) logError(`harness:${step}`, error);
  const reason = known ? error.message : '程序出错';
  const swapped = !!store().getRun(run.id)?.models[step]?.fallback;
  store().advance(run.id, from, {
    stage: 'failed', failedStep: step === 'code' && run.kind === 'build' && error instanceof CodeError ? 'check' : step, failure: reason.slice(0, 200),
    error: swapped ? `两个模型都没成功，最后一次的原因：${reason.replace(/。$/, '')}。` : `没有做成：${reason.replace(/。$/, '')}。`,
  });
}

// ---------- 规划：先判断是回答、反问还是动手做 ----------

function askedBefore(run: Run): Asked | null {
  const asked = run.answers ? store().getRun(run.answers) : null;
  return asked && { prompt: asked.prompt, question: asked.reply, options: asked.suggestions };
}

/** 存下结论。回答和反问到这里就结束了，要做的和要画的才往下走。 */
function conclude(run: Run, verdict: Verdict, emit: Emit): void {
  const timings = { ...run.timings, plan: Date.now() - run.stageAt };
  store().tx(() => {
    if (verdict.kind === 'build' || verdict.kind === 'image') {
      if (store().advance(run.id, 'planning', { ...verdict, timings, stage: 'planned' })) {
        beginStep({ run, emit }, { kind: 'plan', state: 'done', target: verdict.plan.title, started: run.stageAt, ms: timings.plan });
      }
      return;
    }
    if (!store().advance(run.id, 'planning', { ...verdict, timings, stage: 'replied' })) return;
    const options = verdict.suggestions.map((o, i) => `\n${i + 1}. ${o}`).join('');
    store().addMessage(run.projectId, { role: 'assistant', content: verdict.reply + options + sourceNote(run.id) });
  });
}

/** 查过资料的回答，把来源和查询日期一起记进对话，以后接着聊还认得。 */
function sourceNote(runId: string): string {
  const found = store().stepsOf(runId).filter((s) => s.kind === 'search' && s.sources.length);
  if (!found.length) return '';
  const day = new Date(found[0].started).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' });
  return `\n（${day}查，来源：${found.flatMap((s) => s.sources).slice(0, 6).map((s) => `${s.title} ${s.url}`).join('；')}）`;
}

/** 规划时只能用搜索。查够了或次数用完，就必须给出结论。 */
async function decide(desk: Desk, current: Version | null): Promise<Verdict> {
  const { run, who, emit, signal } = desk;
  const talker = new Talker(run, who, 'plan', emit, signal);
  const asked = askedBefore(run);
  const messages = planMessages({ prompt: run.prompt, current, asked, talk: await conversation(desk, talker) });
  const now = { isEdit: !!current && ENTRY in current.tree.text, justAsked: !!asked, taken: Object.keys(current?.tree.images ?? {}) };
  for (let searches = justDrawing(run.prompt) ? MAX_RUN_SEARCHES : 0; ;) {
    const reply = await talker.ask(messages, searches < MAX_RUN_SEARCHES ? [SEARCH] : [], (r) =>
      r.calls.length && searches < MAX_RUN_SEARCHES ? r : { verdict: parsePlan(r.text, now) });
    if ('verdict' in reply) return reply.verdict;
    messages.push({ role: 'assistant', content: reply.text, calls: reply.calls, native: reply.native });
    for (const call of reply.calls) {
      const done = call.name !== SEARCH.name ? { content: '现在只能用 web_search。', failed: true }
        : searches >= MAX_RUN_SEARCHES ? { content: `一次任务最多搜索 ${MAX_RUN_SEARCHES} 次，已经用完，按查到的回答。`, failed: true }
          : await useTool(desk, call);
      searches++;
      messages.push({ role: 'tool', id: call.id, content: done.content, failed: done.failed });
    }
  }
}

export async function runPlan(projectId: string, who: Who, input: StartInput, emit: Emit, signal: AbortSignal): Promise<void> {
  const opened = openRun(projectId, input, who);
  const run = store().advance(opened.id, 'queued', { stage: 'planning', stageAt: Date.now() });
  if (!run) {
    // 重复提交：告诉对方现在到哪一步了，不再执行。
    emit({ t: 'run', run: view(opened) });
    return;
  }
  emit({ t: 'run', run: view(run) });
  if (run.plan) {
    emit({ t: 'run', run: view(store().updateRun(run.id, { stage: 'planned' })) });
    return;
  }

  try {
    const current = store().getVersion(projectId, run.baseVersion);
    conclude(run, await decide({ run, who, emit, signal, tree: copyTree(current?.tree ?? emptyTree()) }, current), emit);
  } catch (error) {
    failRun(run, 'plan', error);
  }
  emit({ t: 'run', run: settled(run.id) });
}

// ---------- 写代码和格式检查 ----------

/** 进入写代码的唯一入口：只收判断为“要做”的任务，在这里扣制作次数。重复提交只会成功一次。 */
const startCoding = (projectId: string, runId: string, who: Who): Run => store().tx(() => {
  const run = runOf(projectId, runId);
  if (run.stage !== 'planned' || (run.kind !== 'build' && run.kind !== 'image') || !run.plan) throw new HttpError(409, '这次任务不能写代码。');
  // 只要图片不算制作次数，画图另有自己的次数。
  if (run.kind === 'image') return store().updateRun(runId, { stage: 'coding', stageAt: Date.now() });
  const base = store().getVersion(projectId, run.baseVersion);
  if (base && sourceSize(base.tree) > MAX_EDITABLE_HTML) {
    return store().updateRun(runId, {
      stage: 'failed', failedStep: 'code', retriesLeft: 0, failure: '代码太长',
      error: '这个小工具的代码已经很长，再加功能容易出错。新建一个项目继续做，这里还能接着提问。',
    });
  }
  const refused = run.charged ? null : quota().charge(who, { build: true });
  if (refused) {
    return store().updateRun(runId, {
      stage: 'failed', failedStep: 'code', retriesLeft: 0, failure: '制作次数用完', error: refusalText(refused),
    });
  }
  return store().updateRun(runId, { stage: 'coding', stageAt: Date.now(), charged: true });
});

/** 检查成品，通过就交给页面试运行。每一份都有自己的编号、轮次和指纹。 */
function offer(run: Run, step: 'code' | 'repair', desk: Desk, note: string, emit: Emit): void {
  const from = step === 'code' ? 'coding' : 'repairing';
  const timings = { ...run.timings, [step]: (run.timings[step] ?? 0) + Date.now() - run.stageAt };
  const { html, problems: [problem] } = checkTree(desk.tree, desk.previous);
  if (problem) throw new CodeError(problem);
  const candidate = newCandidate((run.candidate?.round ?? 0) + 1, html, desk.tree);
  // 修好以后，说明仍用第一次写的那句。
  if (store().advance(run.id, from, { timings, note: (step === 'repair' && run.note) || note, stage: 'trial', stageAt: Date.now(), candidate })) {
    emit({ t: 'candidate', candidate: { id: candidate.id, round: candidate.round, fingerprint: candidate.fingerprint, html, files: candidate.tree } });
  }
}

/** 工具干活用的一份副本。重试时，之前已经画好、付过钱的图直接带上。 */
function deskOf(run: Run, who: Who, tree: Tree, emit: Emit, signal: AbortSignal): Desk {
  const base = store().getVersion(run.projectId, run.baseVersion);
  const mine = copyTree(tree);
  Object.assign(mine.images, painted(run));
  return {
    run, who, emit, signal, tree: mine,
    previous: base?.html ? { html: base.html, keepsFeatures: run.plan!.features.length >= base.plan.features.length } : undefined,
  };
}

/** 只要图片：画好直接存成新版本，不硬做成网页，也不用试运行。 */
async function runPictures(run: Run, desk: Desk): Promise<void> {
  const problems: string[] = [];
  let made = 0;
  for (const want of run.images) {
    const done = Object.hasOwn(desk.tree.images, want.path) || !(await picture(desk, want)).failed;
    if (done) made++;
    else problems.push(store().stepsOf(run.id).findLast((s) => s.kind === 'image' && s.target === want.path)?.note ?? '没有画成。');
  }
  if (!made) throw new CodeError(problems[0] ?? '没有画成');
  const timings = { ...run.timings, code: Date.now() - run.stageAt };
  const base = store().getVersion(run.projectId, run.baseVersion);
  const note = `画好了${made > 1 ? ` ${made} 张` : ''}。${run.reply}${problems.length ? `\n有 ${problems.length} 张没画成：${problems[0]}` : ''}`;
  store().tx(() => {
    if (store().getRun(run.id)?.stage !== 'coding') return;
    const number = store().commitVersion({
      projectId: run.projectId, html: base?.html ?? '', tree: desk.tree, source: 'image', at: Date.now(),
      // 已有的小工具名字和功能清单不变。
      plan: base && ENTRY in base.tree.text ? base.plan : run.plan!,
    }, run.baseVersion);
    if (number === null) {
      store().updateRun(run.id, { timings, stage: 'failed', failedStep: 'code', failure: '版本已经变了', error: '画图期间项目已经更新到别的版本，请重新提一次。' });
      return;
    }
    store().updateRun(run.id, { timings, note, stage: 'done', resultVersion: number });
    store().addMessage(run.projectId, { role: 'assistant', content: `（画好了图片 ${run.images.filter((i) => Object.hasOwn(desk.tree.images, i.path)).map((i) => `${i.path}：${i.prompt}`).join('；')}）\n${note}` });
  });
}

async function jobOf(desk: Desk, talker: Talker) {
  const { run } = desk;
  return {
    prompt: run.prompt, request: run.request, plan: run.plan!, asked: askedBefore(run),
    talk: await conversation(desk, talker), files: listing(desk.tree, run.projectId),
  };
}

export async function runCode(projectId: string, who: Who, runId: string, emit: Emit, signal: AbortSignal): Promise<void> {
  projectOf(projectId, who);
  if (signal.aborted) {
    const cancelled = store().advance(runId, 'planned', { stage: 'interrupted', failedStep: 'code', error: INTERRUPTED, failure: '页面断开' });
    emit({ t: 'run', run: view(cancelled ?? runOf(projectId, runId)) });
    return;
  }
  const run = startCoding(projectId, runId, who);
  if (run.stage === 'failed') {
    emit({ t: 'run', run: settled(run.id) });
    return;
  }
  emit({ t: 'run', run: view(run) });

  try {
    const base = store().getVersion(projectId, run.baseVersion);
    const desk = deskOf(run, who, base?.tree ?? emptyTree(), emit, signal);
    if (run.kind === 'image') await runPictures(run, desk);
    else {
      const talker = new Talker(run, who, 'code', emit, signal);
      const messages = codeMessages({ ...await jobOf(desk, talker), isEdit: !!base && ENTRY in base.tree.text });
      offer(run, 'code', desk, await work(desk, talker, messages, MAX_ROUNDS), emit);
    }
  } catch (error) {
    failRun(run, 'code', error);
  }
  emit({ t: 'run', run: settled(run.id) });
}

// ---------- 报错自动修：保底一次，时间够再修一次 ----------

const startRepair = (projectId: string, runId: string): Run => store().tx(() => {
  const run = runOf(projectId, runId);
  if (run.stage !== 'repairing' || run.repairStarted || !run.candidate || !run.plan || !run.repairKind || run.repairKind === 'stuck') {
    throw new HttpError(409, '这次任务不需要自动修复。');
  }
  return store().updateRun(runId, { repairStarted: true, stageAt: Date.now() });
});

export async function runRepair(projectId: string, who: Who, runId: string, emit: Emit, signal: AbortSignal): Promise<void> {
  projectOf(projectId, who);
  if (signal.aborted) {
    const cancelled = store().advance(runId, 'repairing', { stage: 'interrupted', failedStep: 'repair', error: INTERRUPTED, failure: '页面断开' });
    emit({ t: 'run', run: view(cancelled ?? runOf(projectId, runId)) });
    return;
  }
  const run = startRepair(projectId, runId);
  emit({ t: 'run', run: view(run) });

  try {
    const desk = deskOf(run, who, run.candidate!.tree, emit, signal);
    const talker = new Talker(run, who, 'repair', emit, signal);
    const messages = repairMessages({
      ...await jobOf(desk, talker), isEdit: true, kind: run.repairKind as Exclude<TrialFailure, 'stuck'>, error: run.repairError ?? '',
    });
    // 整个任务共用步数，修复至少留 5 轮。
    offer(run, 'repair', desk, await work(desk, talker, messages, Math.max(5, MAX_ROUNDS - run.rounds)), emit);
  } catch (error) {
    failRun(run, 'repair', error);
  }
  emit({ t: 'run', run: settled(run.id) });
}

// ---------- 试运行结果 ----------

/** 只认当前这份成品的第一次结果。晚到的、对不上编号的都不算，只把现状还回去。 */
export function finishTrial(projectId: string, who: Who, runId: string, mark: CandidateMark, result: TrialResult): ProjectView {
  projectOf(projectId, who);
  const finished = store().tx(() => {
    const run = runOf(projectId, runId);
    if (!BUSY.includes(run.stage) || run.stage === 'repairing') return false;
    if (run.stage !== 'trial' || !run.candidate || !run.plan) throw new HttpError(409, '这次任务还没有到试运行。');
    const { id, round, fingerprint } = run.candidate;
    if (mark.id !== id || mark.round !== round || mark.fingerprint !== fingerprint) return false;

    const timings = { ...run.timings, trial: (run.timings.trial ?? 0) + (Date.now() - run.stageAt) };
    beginStep({ run, emit: () => {} }, {
      kind: 'trial', state: result.ok ? 'done' : 'failed', note: result.ok ? '' : result.error.replace(/\s+/g, ' ').trim().slice(0, 300),
      started: run.stageAt, ms: Date.now() - run.stageAt,
    });
    if (!result.ok) {
      const again = run.repairs === 0 || (run.repairs < MAX_REPAIRS && Date.now() - run.startedAt < REPAIR_AGAIN_MS);
      if (result.kind !== 'stuck' && again) {
        const safeError = result.error.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 300);
        store().updateRun(run.id, {
          timings, stage: 'repairing', stageAt: Date.now(),
          repaired: true, repairs: run.repairs + 1, repairStarted: false, repairKind: result.kind, repairError: safeError,
        });
        return false;
      }
      store().updateRun(run.id, {
        timings, stage: 'failed', failedStep: 'trial', error: result.error.slice(0, 300), failure: `试运行：${result.kind}`,
      });
      return true;
    }
    const number = store().commitVersion({
      projectId, html: run.candidate.html, tree: run.candidate.tree, plan: run.plan,
      source: run.repaired ? 'repair' : run.baseVersion === 0 ? 'create' : 'edit', at: Date.now(),
    }, run.baseVersion);
    if (number === null) {
      store().updateRun(run.id, {
        timings, stage: 'failed', failedStep: 'trial', failure: '版本已经变了',
        error: '生成期间项目已经更新到别的版本，这次的结果没有采用。',
      });
    } else {
      store().updateRun(run.id, { timings, stage: 'done', resultVersion: number });
      const said = [run.reply, `（做好了版本 ${number}：${run.plan.title}）`, run.note].filter(Boolean).join('\n');
      store().addMessage(projectId, { role: 'assistant', content: said });
    }
    return true;
  });
  if (finished) log(store().getRun(runId)!);
  return getProject(projectId, who);
}

// ---------- 小工具的数据 ----------

export function getData(projectId: string, who: Who): SavedData {
  projectOf(projectId, who);
  return store().getData(projectId);
}

/** 存成返回新编号。这期间别的标签页改过就返回 null，由页面换成最新的。 */
export function saveData(projectId: string, who: Who, body: Record<string, unknown>): number | null {
  projectOf(projectId, who);
  const data = readAppData(body.data);
  const { revision, writer, seq } = body;
  if (!data || !Number.isSafeInteger(revision) || !Number.isSafeInteger(seq) || typeof writer !== 'string' || !/^[\w-]{8,64}$/.test(writer)) {
    throw new HttpError(400, '数据的格式不对。');
  }
  if (dataBytes(data) > MAX_APP_DATA) throw new HttpError(413, `数据超过 ${MAX_APP_DATA / 1024} KB，没有存上。`);
  return store().tx(() => store().saveData(projectId, { data, revision: revision as number, writer, seq: seq as number }));
}
