import 'server-only';
import { FALLBACK, MODEL_LABEL, modeOf } from '../lib/modes.ts';
import type { LiveModelId, ModelUse, StepId, StreamEvent, Usage } from '../lib/types.ts';
import { Cancelled, ModelError, streamChat, type ChatEvents, type ChatResult } from './models.ts';
import { PlanError } from './plan.ts';
import type { Message, ToolSpec } from './protocol.ts';
import { quota, type Who } from './quota.ts';
import { INTERRUPTED, isStale } from './runs.ts';
import { store, type Run } from './store.ts';

export type Emit = (event: StreamEvent) => void;
export class CodeError extends Error {}
/** 备用模型今天不能再用。消息直接给用户看。 */
export class NoBackup extends Error {}

/** 模型说太忙时，隔多久再问一次。测试里改短。 */
export const patience = { ms: [1500, 4000] };
const STAGE: Partial<Record<StepId, Run['stage']>> = { plan: 'planning', code: 'coding', repair: 'repairing' };

export function ensureAlive(runId: string, step: StepId, signal: AbortSignal): void {
  if (signal.aborted) throw new Cancelled();
  const stage = STAGE[step]!;
  const latest = store().getRun(runId);
  if (!latest || latest.stage !== stage) throw new Cancelled();
  if (isStale(latest)) {
    store().advance(runId, stage, { stage: 'interrupted', failedStep: step, error: INTERRUPTED, failure: '太久没有动静' });
    throw new Cancelled();
  }
}

/** 等一件事做完，期间按时报告“还在做”。页面断开就不等了，那件事自己接着做。 */
export async function waitFor<T>(runId: string, signal: AbortSignal, work: Promise<T>): Promise<T> {
  const beat = setInterval(() => store().touchRun(runId), 5000);
  let leave = () => {};
  const gone = new Promise<never>((_, reject) => {
    leave = () => reject(new Cancelled());
    if (signal.aborted) leave();
    else signal.addEventListener('abort', leave, { once: true });
  });
  try {
    return await Promise.race([work, gone]);
  } finally {
    clearInterval(beat);
    signal.removeEventListener('abort', leave);
  }
}

/**
 * 和模型的一段对话。失败换一次备用模型，换了以后带着已经做完的部分接着做，不从头来。
 */
export class Talker {
  private use: ModelUse & { model: LiveModelId };
  private readonly run: Run;
  private readonly who: Who;
  private readonly step: StepId;
  private readonly emit: Emit;
  private readonly signal: AbortSignal;

  constructor(run: Run, who: Who, step: StepId, emit: Emit, signal: AbortSignal) {
    this.run = run;
    this.who = who;
    this.step = step;
    this.emit = emit;
    this.signal = signal;
    this.use = { model: modeOf(run.mode).model, fallback: null };
  }

  /** accept 不满意就抛 PlanError 或 CodeError，也会换备用再问一次。restart 在重问前调用，清掉写了一半的显示。 */
  async ask<T>(messages: Message[], tools: ToolSpec[], accept: (result: ChatResult) => T, live: ChatEvents = {}, restart = () => {}): Promise<T> {
    for (let waits = 0; ;) {
      try {
        return accept(await this.once(messages, tools, live));
      } catch (error) {
        if (!(error instanceof ModelError) && !(error instanceof PlanError) && !(error instanceof CodeError)) throw error;
        ensureAlive(this.run.id, this.step, this.signal);
        restart();
        if (error instanceof ModelError && error.busy && waits < patience.ms.length) {
          await waitFor(this.run.id, this.signal, new Promise((r) => setTimeout(r, patience.ms[waits++])));
          continue;
        }
        if (this.use.fallback) throw error;
        this.swap(error.message);
        waits = 0;
      }
    }
  }

  private swap(reason: string): void {
    const from = this.use.model;
    const model = FALLBACK[from];
    if (model === 'deepseek-flash' && !store().getRun(this.run.id)?.usedDeepseek) {
      if (quota().charge(this.who, { deepseek: true })) {
        throw new NoBackup(`${MODEL_LABEL[from]} 没做成（${reason}），备用模型今天的次数也用完了。`);
      }
      store().updateRun(this.run.id, { usedDeepseek: true });
    }
    this.use = { model, fallback: { from, reason } };
  }

  private async once(messages: Message[], tools: ToolSpec[], live: ChatEvents): Promise<ChatResult> {
    const { run, step, emit, signal } = this;
    ensureAlive(run.id, step, signal);
    store().updateRun(run.id, { models: { ...store().getRun(run.id)!.models, [step]: this.use } });
    emit({ t: 'model', step, use: this.use });
    let touched = Date.now();
    const keepAlive = () => {
      if (Date.now() - touched > 1000) {
        touched = Date.now();
        store().touchRun(run.id);
      }
    };
    const result = await streamChat(this.use.model, messages, {
      delta: (text) => { keepAlive(); emit({ t: 'delta', text }); live.delta?.(text); },
      thinking: () => { keepAlive(); emit({ t: 'thinking' }); },
      call: (index, name, args) => { keepAlive(); live.call?.(index, name, args); },
    }, signal, undefined, tools);
    const usage: Usage = { model: this.use.model, step, ...result.usage };
    store().updateRun(run.id, { usage: [...store().getRun(run.id)!.usage, usage] });
    return result;
  }
}

export const isKnown = (error: unknown): error is Error =>
  error instanceof ModelError || error instanceof PlanError || error instanceof CodeError;
