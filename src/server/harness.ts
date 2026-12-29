import 'server-only';
import { dataBytes, readAppData } from '../lib/app-data.ts';
import { splitReply } from '../lib/app-html.ts';
import { singlePage, sourceSize, type Tree } from '../lib/files.ts';
import {
  HISTORY, KEEP_DAYS, MAX_APP_DATA, MAX_EDITABLE_HTML, MAX_PROJECTS, MAX_PROMPT, MAX_RETRIES, MAX_SITE_PROJECTS,
} from '../lib/limits.ts';
import { FALLBACK, MODEL_LABEL, modeOf } from '../lib/modes.ts';
import type {
  CandidateMark, ModeId, ModelId, ModelUse, ProjectSummary, ProjectView, RunView, SavedData, StepId, StreamEvent, TrialFailure, TrialResult, Usage, Verdict,
} from '../lib/types.ts';
import { checkScriptSyntax, checkTree } from './check.ts';
import { HttpError, logError } from './errors.ts';
import { Cancelled, ModelError, streamChat, type ChatResult } from './models.ts';
import { parsePlan, PlanError } from './plan.ts';
import { codeMessages, planMessages, repairMessages, type Asked, type Message } from './prompts.ts';
import { dailyCaps, parallelCaps, quota, type Scope, type Who } from './quota.ts';
import { BUSY, INTERRUPTED, isStale } from './runs.ts';
import { newCandidate, ownerOf, store, type Project, type Run } from './store.ts';

type Emit = (event: StreamEvent) => void;

const DAY = 86_400_000;
export class CodeError extends Error {}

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
    candidate: _c, repairStarted: _rs, repairKind: _rk, repairError: _re, stageAt: _s, touchedAt: _t, ...rest
  } = run;
  return rest;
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
  store().deleteProject(id);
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
    candidate: null, repaired: false, repairStarted: false, repairKind: null, repairError: null, stageAt: now, touchedAt: now, ...input,
  };
}

const TOMORROW = '明天 0 点（北京时间）恢复';
const refusalText = (what: Scope): string => {
  const caps = dailyCaps();
  return {
    msg_visitor: `你今天的 ${caps.msg_visitor} 条消息用完了，${TOMORROW}。`,
    msg_ip: `你所在的网络今天已经发了 ${caps.msg_ip} 条消息，${TOMORROW}。`,
    msg_site: `今天全站的消息次数用完了，${TOMORROW}。`,
    visitor: `你今天的 ${caps.visitor} 次制作用完了，${TOMORROW}。还能接着聊天和提问。`,
    ip: `你所在的网络今天已经做了 ${caps.ip} 次，${TOMORROW}。还能接着聊天和提问。`,
    site: `今天全站的制作次数用完了，${TOMORROW}。还能接着聊天和提问。`,
    deepseek: '极速今天的次数用完了，换成标准或深度思考再试。',
  }[what];
};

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
  store().dropUnopened(now - KEEP_DAYS * DAY);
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
      retryOf: old.id, retriesLeft: old.retriesLeft - 1,
      // 规划已经做好、版本也没变过，就不再花钱重做一遍。
      ...(old.plan && old.baseVersion === project.currentVersion && {
        kind: old.kind, reply: old.reply, request: old.request ?? '', plan: old.plan, models: { plan: old.models.plan }, timings: { plan: old.timings.plan },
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

// ---------- 调模型：失败换一次备用 ----------

/** 备用模型今天不能再用。消息直接给用户看。 */
class NoBackup extends Error {}

function ensureAlive(runId: string, activeStage: Run['stage'], step: StepId, signal: AbortSignal): void {
  if (signal.aborted) throw new Cancelled();
  const latest = store().getRun(runId);
  if (!latest || latest.stage !== activeStage) throw new Cancelled();
  if (isStale(latest)) {
    store().advance(runId, activeStage, { stage: 'interrupted', failedStep: step, error: INTERRUPTED, failure: '太久没有动静' });
    throw new Cancelled();
  }
}

async function callWithFallback<T>(
  run: Run, who: Who, step: StepId, messages: Message[], emit: Emit, signal: AbortSignal,
  accept: (result: ChatResult) => T,
): Promise<T> {
  const activeStage: Run['stage'] = step === 'plan' ? 'planning' : step === 'repair' ? 'repairing' : 'coding';
  let usage: Usage[] = run.usage;
  const attempt = async (use: ModelUse): Promise<T> => {
    ensureAlive(run.id, activeStage, step, signal);
    const currentModels = store().getRun(run.id)?.models ?? run.models;
    store().updateRun(run.id, { models: { ...currentModels, [step]: use } });
    emit({ t: 'model', step, use });
    let touched = Date.now();
    const keepAlive = () => {
      if (Date.now() - touched > 1000) {
        touched = Date.now();
        store().touchRun(run.id);
      }
    };
    const result = await streamChat(use.model, messages, {
      delta: (text) => { keepAlive(); emit({ t: 'delta', text }); },
      thinking: () => { keepAlive(); emit({ t: 'thinking' }); },
    }, signal);
    usage = [...usage, { model: use.model, step, ...result.usage }];
    store().updateRun(run.id, { usage });
    return accept(result);
  };

  const first: ModelId = modeOf(run.mode).model;
  try {
    return await attempt({ model: first, fallback: null });
  } catch (error) {
    if (!(error instanceof ModelError) && !(error instanceof PlanError) && !(error instanceof CodeError)) throw error;
    ensureAlive(run.id, activeStage, step, signal);
    const reason = error.message;
    const backup = FALLBACK[first];
    if (backup === 'deepseek-flash' && !store().getRun(run.id)?.usedDeepseek) {
      if (quota().charge(who, { deepseek: true })) {
        throw new NoBackup(`${MODEL_LABEL[first]} 没做成（${reason}），备用模型今天的次数也用完了。`);
      }
      store().updateRun(run.id, { usedDeepseek: true });
    }
    return await attempt({ model: backup, fallback: { from: first, reason } });
  }
}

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
  const known = error instanceof ModelError || error instanceof PlanError || error instanceof CodeError;
  if (!known) logError(`harness:${step}`, error);
  const reason = known ? error.message : '程序出错';
  store().advance(run.id, from, {
    stage: 'failed', failedStep: step, error: `两个模型都没成功，最后一次的原因：${reason}。`, failure: reason,
  });
}

// ---------- 规划：先判断是回答、反问还是动手做 ----------

function askedBefore(run: Run): Asked | null {
  const asked = run.answers ? store().getRun(run.answers) : null;
  return asked && { prompt: asked.prompt, question: asked.reply, options: asked.suggestions };
}

/** 存下结论。回答和反问到这里就结束了，只有要做的才能往下走。 */
function conclude(run: Run, verdict: Verdict): void {
  const timings = { ...run.timings, plan: Date.now() - run.stageAt };
  store().tx(() => {
    if (verdict.kind === 'build') {
      store().advance(run.id, 'planning', { ...verdict, timings, stage: 'planned' });
      return;
    }
    if (!store().advance(run.id, 'planning', { ...verdict, timings, stage: 'replied' })) return;
    const options = verdict.suggestions.map((o, i) => `\n${i + 1}. ${o}`).join('');
    store().addMessage(run.projectId, { role: 'assistant', content: verdict.reply + options });
  });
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
    const asked = askedBefore(run);
    const messages = planMessages({ prompt: run.prompt, current, asked, history: store().history(projectId, run.messageId, HISTORY) });
    conclude(run, await callWithFallback(run, who, 'plan', messages, emit, signal,
      (r) => parsePlan(r.text, { isEdit: !!current, justAsked: !!asked })));
  } catch (error) {
    failRun(run, 'plan', error);
  }
  emit({ t: 'run', run: settled(run.id) });
}

// ---------- 写代码和格式检查 ----------

/** 进入写代码的唯一入口：只收判断为“要做”的任务，在这里扣制作次数。重复提交只会成功一次。 */
const startCoding = (projectId: string, runId: string, who: Who): Run => store().tx(() => {
  const run = runOf(projectId, runId);
  if (run.stage !== 'planned' || run.kind !== 'build' || !run.plan) throw new HttpError(409, '这次任务不能写代码。');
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
function offer(run: Run, step: 'code' | 'repair', tree: Tree, note: string, emit: Emit): void {
  const from = step === 'code' ? 'coding' : 'repairing';
  const timings = { ...run.timings, [step]: Date.now() - run.stageAt };
  const base = store().getVersion(run.projectId, run.baseVersion);
  const { html, problems: [problem] } = checkTree(tree, base?.html
    ? { html: base.html, keepsFeatures: run.plan!.features.length >= base.plan.features.length }
    : undefined);
  if (problem) {
    store().advance(run.id, from, {
      timings, note, stage: 'failed', failedStep: step === 'code' ? 'check' : 'repair', error: problem, failure: problem,
    });
    return;
  }
  const candidate = newCandidate((run.candidate?.round ?? 0) + 1, html, tree);
  if (store().advance(run.id, from, { timings, note, stage: 'trial', stageAt: Date.now(), candidate })) {
    emit({ t: 'candidate', candidate: { id: candidate.id, round: candidate.round, fingerprint: candidate.fingerprint, html, files: candidate.tree } });
  }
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
    const plan = run.plan!;
    const base = store().getVersion(projectId, run.baseVersion);
    const messages = codeMessages({ prompt: run.prompt, request: run.request, plan, asked: askedBefore(run), currentHtml: base?.html });
    const reply = await callWithFallback(run, who, 'code', messages, emit, signal, (r) => {
      const parsed = splitReply(r.text);
      if (/<\/html>\s*$/i.test(parsed.html)) {
        const syntax = checkScriptSyntax(parsed.html);
        if (syntax) throw new CodeError(syntax);
      }
      return parsed;
    });
    offer(run, 'code', singlePage(reply.html), reply.note, emit);
  } catch (error) {
    failRun(run, 'code', error);
  }
  emit({ t: 'run', run: settled(run.id) });
}

// ---------- 报错自动修一次 ----------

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
    const plan = run.plan!;
    const messages = repairMessages({
      prompt: run.prompt,
      request: run.request,
      plan,
      currentHtml: run.candidate!.html,
      kind: run.repairKind as Exclude<TrialFailure, 'stuck'>,
      error: run.repairError ?? '',
    });
    const reply = await callWithFallback(run, who, 'repair', messages, emit, signal, (r) => {
      const parsed = splitReply(r.text);
      if (/<\/html>\s*$/i.test(parsed.html)) {
        const syntax = checkScriptSyntax(parsed.html);
        if (syntax) throw new CodeError(syntax);
      }
      return parsed;
    });
    offer(run, 'repair', singlePage(reply.html), reply.note, emit);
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
    if (!result.ok) {
      if (result.kind !== 'stuck' && !run.repaired) {
        const safeError = result.error.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 300);
        store().updateRun(run.id, {
          timings, stage: 'repairing', stageAt: Date.now(),
          repaired: true, repairStarted: false, repairKind: result.kind, repairError: safeError,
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
