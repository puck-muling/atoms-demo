import 'server-only';
import { checkHtml, splitReply } from '../lib/app-html.ts';
import { MAX_EDITABLE_HTML, MAX_PROMPT, MAX_RETRIES } from '../lib/limits.ts';
import { FALLBACK, MODEL_LABEL, modeOf } from '../lib/modes.ts';
import type {
  ModeId, ModelId, ModelUse, ProjectView, RunView, StepId, StreamEvent, TrialResult, Usage,
} from '../lib/types.ts';
import { Cancelled, ModelError, streamChat, type ChatResult } from './models.ts';
import { parsePlan, PlanError } from './plan.ts';
import { codeMessages, planMessages, type Message } from './prompts.ts';
import { dailyCaps, parallelCaps, quota, type Refusal, type Who } from './quota.ts';
import { isStale } from './runs.ts';
import { store, type Project, type Run } from './store.ts';

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Emit = (event: StreamEvent) => void;

const INTERRUPTED = '生成被中断了。';

// ---------- 读 ----------

/** 一步结束时记一行日志：只有编号、模型、用时和用量，不记用户写了什么，也不记访客和 IP。 */
function log(run: Run): void {
  const models = Object.fromEntries(Object.entries(run.models).map(([k, v]) => [k, v.fallback ? `${v.fallback.from}>${v.model}` : v.model]));
  console.log(JSON.stringify({
    at: new Date().toISOString(), run: run.id.slice(0, 8), mode: run.mode, stage: run.stage, failedStep: run.failedStep ?? undefined,
    models, ms: run.timings, tokens: run.usage.map((u) => `${u.model}:${u.input}/${u.output}`), error: run.error ?? undefined,
  }));
}

async function settled(id: string): Promise<RunView> {
  const run = (await store.getRun(id))!;
  log(run);
  return view(run);
}

async function report(projectId: string, runId: string, who: Who): Promise<ProjectView> {
  log((await store.getRun(runId))!);
  return getProject(projectId, who);
}

const view = (run: Run): RunView => {
  const { projectId: _p, visitorId: _v, usedDeepseek: _d, candidate: _c, stageAt: _s, touchedAt: _t, ...rest } = run;
  return structuredClone(rest);
};

/** 不是本人的项目，和不存在一样回答，不透露它存在。 */
async function projectOf(id: string, who: Who): Promise<Project> {
  const project = await store.getProject(id);
  if (!project || project.visitorId !== who.visitor) throw new HttpError(404, '找不到这个项目。');
  return project;
}

async function liveRuns(projectId: string): Promise<Run[]> {
  const runs = await store.listRuns(projectId);
  return Promise.all(runs.map((run) =>
    isStale(run) ? store.updateRun(run.id, { stage: 'interrupted', error: INTERRUPTED, candidate: null }) : run));
}

/** 太久没动静的任务已经让出名额，先标成中断，不能再接着做。 */
async function runOf(projectId: string, runId: string): Promise<Run> {
  const run = (await liveRuns(projectId)).find((r) => r.id === runId);
  if (!run) throw new HttpError(404, '找不到这次任务。');
  return run;
}

export async function getProject(id: string, who: Who): Promise<ProjectView> {
  const project = await projectOf(id, who);
  const version = await store.getVersion(id, project.currentVersion);
  const runs = await liveRuns(id);
  return {
    id,
    title: project.title,
    currentVersion: project.currentVersion,
    html: version?.html ?? null,
    runs: runs.map(view),
  };
}

// ---------- 新建 ----------

function cleanPrompt(raw: unknown): string {
  const prompt = typeof raw === 'string' ? raw.trim() : '';
  if (!prompt) throw new HttpError(400, '先写一句想做什么。');
  if (prompt.length > MAX_PROMPT) throw new HttpError(400, `最多写 ${MAX_PROMPT} 个字。`);
  return prompt;
}

function newRun(input: Pick<Run, 'id' | 'projectId' | 'visitorId' | 'prompt' | 'mode' | 'baseVersion' | 'retryOf' | 'retriesLeft'>): Run {
  const now = Date.now();
  return {
    ...input,
    stage: 'queued', plan: null, note: '', models: {}, timings: {}, usage: [],
    failedStep: null, error: null, resultVersion: null, candidate: null, usedDeepseek: false, stageAt: now, touchedAt: now,
  };
}

const refusalText = (what: Refusal): string => {
  const caps = dailyCaps();
  return {
    visitor: `你今天的 ${caps.visitor} 次用完了，明天 0 点（北京时间）恢复。`,
    ip: `你所在的网络今天已经用了 ${caps.ip} 次，明天 0 点（北京时间）恢复。`,
    site: '今天全站的次数用完了，明天 0 点（北京时间）恢复。',
    deepseek: '极速今天的次数用完了，换成标准或深度思考再试。',
  }[what];
};

/** 所有任务都从这里进：先扣次数，再占名额，占不到就退回。重试不扣任务次数。 */
async function admit(run: Run, who: Who): Promise<void> {
  const usedDeepseek = modeOf(run.mode).model === 'deepseek-flash';
  const cost = { task: !run.retryOf, deepseek: usedDeepseek };
  const refused = quota().charge(who, cost);
  if (refused) throw new HttpError(429, refusalText(refused));
  const verdict = await store.admitRun({ ...run, usedDeepseek }, parallelCaps());
  if (verdict === 'ok') return;
  quota().refund(who, cost);
  throw new HttpError(409, verdict === 'visitor'
    ? '你有一个任务正在做，等它做完再提要求。'
    : '现在做的人有点多，过一会儿再试。');
}

export async function createProject(rawPrompt: unknown, mode: ModeId, who: Who): Promise<string> {
  const prompt = cleanPrompt(rawPrompt);
  const id = crypto.randomUUID();
  const now = Date.now();
  await admit(newRun({
    id: crypto.randomUUID(), projectId: id, visitorId: who.visitor, prompt, mode,
    baseVersion: 0, retryOf: null, retriesLeft: MAX_RETRIES,
  }), who);
  await store.createProject({ id, visitorId: who.visitor, title: '新项目', currentVersion: 0, createdAt: now });
  await store.addMessage({ projectId: id, role: 'user', content: prompt, at: now });
  return id;
}

export type StartInput = { runId: string; prompt?: unknown; retryOf?: string; mode: ModeId };

/** 登记一次任务。编号已经存在时直接返回原来那次，不会再建一次。 */
async function openRun(projectId: string, input: StartInput, who: Who): Promise<Run> {
  const project = await projectOf(projectId, who);
  const runs = await liveRuns(projectId);
  const existing = runs.find((r) => r.id === input.runId);
  if (existing) return existing;
  if (await store.getRun(input.runId)) throw new HttpError(404, '找不到这次任务。');

  const base = await store.getVersion(projectId, project.currentVersion);
  if (base && base.html.length > MAX_EDITABLE_HTML) {
    throw new HttpError(422, '这个小工具的代码已经很长，再加功能容易出错。新建一个项目继续做。');
  }

  let prompt: string;
  let retriesLeft = MAX_RETRIES;
  let plan: Run['plan'] = null;
  let planned: Partial<Run> = {};
  if (input.retryOf) {
    const old = runs.find((r) => r.id === input.retryOf);
    if (!old || (old.stage !== 'failed' && old.stage !== 'interrupted')) throw new HttpError(409, '这次任务不需要重试。');
    // 每次失败只能接着重试一次，总数有上限，免费重试不会变成无限次。
    if (runs.some((r) => r.retryOf === old.id)) throw new HttpError(409, '这次任务已经重试过了。');
    if (old.retriesLeft <= 0) throw new HttpError(429, `已经重试 ${MAX_RETRIES} 次，换个说法重新提一次要求。`);
    retriesLeft = old.retriesLeft - 1;
    prompt = old.prompt;
    // 规划已经做好、版本也没变过，就不再花钱重做一遍。
    if (old.plan && !old.plan.unsupported && old.baseVersion === project.currentVersion) {
      plan = old.plan;
      planned = { models: { plan: old.models.plan }, timings: { plan: old.timings.plan } };
    }
  } else {
    prompt = cleanPrompt(input.prompt);
  }

  const run: Run = {
    ...newRun({
      id: input.runId, projectId, visitorId: who.visitor, prompt, mode: input.mode,
      baseVersion: project.currentVersion, retryOf: input.retryOf ?? null, retriesLeft,
    }),
    ...planned,
    plan,
  };
  await admit(run, who);
  if (!run.retryOf) await store.addMessage({ projectId, role: 'user', content: prompt, at: Date.now() });
  return run;
}

// ---------- 调模型：失败换一次备用 ----------

/** 备用模型今天不能再用。消息直接给用户看。 */
class NoBackup extends Error {}

async function callWithFallback<T>(
  run: Run, who: Who, step: StepId, messages: Message[], emit: Emit, signal: AbortSignal,
  accept: (result: ChatResult) => T,
): Promise<T> {
  let usage: Usage[] = run.usage;
  const attempt = async (use: ModelUse): Promise<T> => {
    await store.updateRun(run.id, { models: { ...run.models, [step]: use } });
    emit({ t: 'model', step, use });
    let touched = Date.now();
    const keepAlive = () => {
      if (Date.now() - touched > 1000) {
        touched = Date.now();
        void store.updateRun(run.id, {});
      }
    };
    const result = await streamChat(use.model, messages, {
      delta: (text) => { keepAlive(); emit({ t: 'delta', text }); },
      thinking: () => { keepAlive(); emit({ t: 'thinking' }); },
    }, signal);
    usage = [...usage, { model: use.model, step, ...result.usage }];
    await store.updateRun(run.id, { usage });
    return accept(result);
  };

  const first: ModelId = modeOf(run.mode).model;
  try {
    return await attempt({ model: first, fallback: null });
  } catch (error) {
    if (!(error instanceof ModelError) && !(error instanceof PlanError)) throw error;
    const reason = error.message;
    const backup = FALLBACK[first];
    if (backup === 'deepseek-flash' && !run.usedDeepseek) {
      if (quota().charge(who, { task: false, deepseek: true })) {
        throw new NoBackup(`${MODEL_LABEL[first]} 没做成（${reason}），备用模型今天的次数也用完了。`);
      }
      await store.updateRun(run.id, { usedDeepseek: true });
    }
    return await attempt({ model: backup, fallback: { from: first, reason } });
  }
}

async function failRun(run: Run, step: StepId, error: unknown): Promise<Run> {
  if (error instanceof Cancelled) {
    return store.updateRun(run.id, { stage: 'interrupted', failedStep: step, error: INTERRUPTED, candidate: null });
  }
  if (error instanceof NoBackup) {
    return store.updateRun(run.id, { stage: 'failed', failedStep: step, candidate: null, error: error.message });
  }
  if (!(error instanceof ModelError) && !(error instanceof PlanError)) console.error('[harness]', step, error);
  const reason = error instanceof ModelError || error instanceof PlanError ? error.message : '程序出错';
  return store.updateRun(run.id, {
    stage: 'failed', failedStep: step, candidate: null,
    error: `两个模型都没成功，最后一次的原因：${reason}。`,
  });
}

// ---------- 规划 ----------

export async function runPlan(projectId: string, who: Who, input: StartInput, emit: Emit, signal: AbortSignal): Promise<void> {
  const opened = await openRun(projectId, input, who);
  const run = await store.claimRun(opened.id, 'queued', 'planning');
  if (!run) {
    // 重复提交：告诉对方现在到哪一步了，不再执行。
    emit({ t: 'run', run: view(opened) });
    return;
  }
  emit({ t: 'run', run: view(run) });
  if (run.plan) {
    emit({ t: 'run', run: view(await store.updateRun(run.id, { stage: 'planned' })) });
    return;
  }

  try {
    const base = await store.getVersion(projectId, run.baseVersion);
    const recent = (await store.recentUserMessages(projectId, 4)).slice(0, -1);
    const messages = planMessages({
      prompt: run.prompt,
      current: base ? { plan: base.plan, html: base.html, recent } : undefined,
    });
    const plan = await callWithFallback(run, who, 'plan', messages, emit, signal, (r) => parsePlan(r.text, !!base));
    const timings = { ...run.timings, plan: Date.now() - run.stageAt };
    await store.updateRun(run.id, plan.unsupported
      ? { plan, timings, stage: 'failed', failedStep: 'plan', error: plan.unsupported }
      : { plan, timings, stage: 'planned' });
  } catch (error) {
    await failRun(run, 'plan', error);
  }
  emit({ t: 'run', run: await settled(run.id) });
}

// ---------- 写代码和格式检查 ----------

export async function runCode(projectId: string, who: Who, runId: string, emit: Emit, signal: AbortSignal): Promise<void> {
  await projectOf(projectId, who);
  await runOf(projectId, runId);
  const run = await store.claimRun(runId, 'planned', 'coding');
  if (!run?.plan) throw new HttpError(409, '这次任务已经在做了。');
  emit({ t: 'run', run: view(run) });

  try {
    const base = await store.getVersion(projectId, run.baseVersion);
    const messages = codeMessages({ prompt: run.prompt, plan: run.plan, currentHtml: base?.html });
    const reply = await callWithFallback(run, who, 'code', messages, emit, signal, (r) => splitReply(r.text));
    const timings = { ...run.timings, code: Date.now() - run.stageAt };
    const problem = checkHtml(reply.html, base
      ? { html: base.html, keepsFeatures: run.plan.features.length >= base.plan.features.length }
      : undefined);
    if (problem) {
      await store.updateRun(run.id, { timings, note: reply.note, stage: 'failed', failedStep: 'check', error: problem });
    } else {
      await store.updateRun(run.id, { timings, note: reply.note, stage: 'trial', stageAt: Date.now(), candidate: reply.html });
      emit({ t: 'html', html: reply.html });
    }
  } catch (error) {
    await failRun(run, 'code', error);
  }
  emit({ t: 'run', run: await settled(run.id) });
}

// ---------- 试运行结果 ----------

export async function finishTrial(projectId: string, who: Who, runId: string, result: TrialResult): Promise<ProjectView> {
  const project = await projectOf(projectId, who);
  const run = await runOf(projectId, runId);
  if (run.stage !== 'trial' || !run.candidate || !run.plan) throw new HttpError(409, '这次任务已经结束了。');

  const timings = { ...run.timings, trial: Date.now() - run.stageAt };
  if (!result.ok) {
    await store.updateRun(run.id, { timings, stage: 'failed', failedStep: 'trial', error: result.error.slice(0, 300) });
    return report(projectId, runId, who);
  }
  const number = await store.commitVersion({
    projectId, html: run.candidate, plan: run.plan,
    source: run.baseVersion === 0 ? 'create' : 'edit', at: Date.now(),
  }, run.baseVersion);
  if (number === null) {
    await store.updateRun(run.id, {
      timings, stage: 'failed', failedStep: 'trial', candidate: null,
      error: `生成期间项目已经更新到版本 ${project.currentVersion}，这次的结果没有采用。`,
    });
  } else {
    await store.updateRun(run.id, { timings, stage: 'done', resultVersion: number, candidate: null });
    if (run.note) await store.addMessage({ projectId, role: 'assistant', content: run.note, at: Date.now() });
  }
  return report(projectId, runId, who);
}
