'use client';

import { useEffect, useState } from 'react';
import { MODEL_LABEL, modeOf } from '@/lib/modes';
import type { ModelUse, RunView, StepId } from '@/lib/types';
import { Signature } from './Logo';

/** 正在进行的这一步的实时情况。began 是整个任务开始的时间。 */
export type Live = { step: StepId; startedAt: number; began: number; thinking: boolean; note: string };

type StepState = 'waiting' | 'active' | 'done' | 'failed';

const BASE_STEPS: { id: StepId; name: string }[] = [
  { id: 'plan', name: '规划' },
  { id: 'code', name: '写代码' },
  { id: 'check', name: '检查格式' },
  { id: 'trial', name: '试运行' },
];
const REPAIR_STEPS: { id: StepId; name: string }[] = [
  { id: 'plan', name: '规划' },
  { id: 'code', name: '写代码' },
  { id: 'check', name: '检查格式' },
  { id: 'repair', name: '报错了，正在自动修' },
  { id: 'trial', name: '试运行' },
];

function stateOf(run: RunView, step: StepId, steps: { id: StepId }[]): StepState {
  if (run.stage === 'done') return 'done';
  const order = steps.findIndex((s) => s.id === step);
  const active: Partial<Record<RunView['stage'], StepId>> = {
    queued: 'plan', planning: 'plan', planned: 'code', coding: 'code', repairing: 'repair', trial: 'trial',
  };
  const hasRepair = steps.some((s) => s.id === 'repair');
  // 失败或中断时，没记下是哪一步，就取第一个没做完的。
  const at = active[run.stage] ?? run.failedStep
    ?? (run.timings.plan === undefined ? 'plan'
      : run.timings.code === undefined ? 'code'
        : hasRepair && run.timings.repair === undefined ? 'repair' : 'trial');
  const now = steps.findIndex((s) => s.id === at);
  if (order < now) return 'done';
  if (order > now) return 'waiting';
  return active[run.stage] ? 'active' : 'failed';
}

const seconds = (ms: number) => {
  if (ms < 9950) return `${(ms / 1000).toFixed(1)} 秒`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
};

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [since]);
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return <>{s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`}</>;
}

const fallbackText = (use: ModelUse | undefined) =>
  use?.fallback
    ? `${MODEL_LABEL[use.fallback.from]} 没做成（${use.fallback.reason}），已换 ${MODEL_LABEL[use.model]} 重做这一步。`
    : null;

const total = (run: RunView) => Object.values(run.timings).reduce((sum, ms) => sum + ms, 0);

export function RunCard({ run, live, previous, latest, busy, onRetry, onPick }: {
  run: RunView;
  live: Live | null;
  /** 上一个版本的功能清单，用来标出这次新增或改过的条目。 */
  previous: string[] | null;
  latest: boolean;
  busy: boolean;
  onRetry: () => void;
  /** 点了建议或选项。只填进输入框，由用户自己发送。 */
  onPick: (text: string) => void;
}) {
  const ended = run.stage === 'failed' || run.stage === 'interrupted';
  const note = live?.note || run.note;
  const swappedPlan = fallbackText(run.models.plan);

  // 回答和反问：没有步骤，直接显示文字。
  if (run.stage === 'replied') {
    return (
      <article className="run" data-kind={run.kind}>
        <p className="ask">{run.prompt}</p>
        <div className="signature"><Signature /></div>
        <p className="reply">{run.reply}</p>
        {latest && run.suggestions.length > 0 && (
          <ul className="picks" aria-label={run.kind === 'ask' ? '选一个，或者自己写' : '接下来可以'}>
            {run.suggestions.map((s) => <li key={s}><button type="button" className="quiet" onClick={() => onPick(s)}>{s}</button></li>)}
          </ul>
        )}
        {latest && run.kind === 'ask' && <p className="by">点一个填进输入框，也可以自己写。</p>}
        {swappedPlan && <p className="by">{swappedPlan}</p>}
        <p className="by">{run.models.plan && MODEL_LABEL[run.models.plan.model]}，{seconds(total(run))}</p>
      </article>
    );
  }

  // 判断出要做之前，只显示第一步；进入自动修复后加上修复步骤。
  const hasRepair = run.stage === 'repairing' || !!run.repaired || !!run.models.repair || run.timings.repair !== undefined || run.failedStep === 'repair';
  const fullSteps = hasRepair ? REPAIR_STEPS : BASE_STEPS;
  const steps = run.kind === 'build' ? fullSteps : fullSteps.slice(0, 1);
  const activeStep = steps.find(({ id }) => stateOf(run, id, steps) === 'active');
  const done = run.stage === 'done';
  const current = run.kind !== 'build' ? '正在整理需求'
    : activeStep?.id === 'repair' ? activeStep.name
    : activeStep ? '正在' + activeStep.name : '';
  return (
    <article className="run" data-kind={run.kind}>
      <p className="ask">{run.prompt}</p>
      <div className="signature"><Signature /></div>
      {run.reply && <p className="reply">{run.reply}</p>}
      {steps.map(({ id }) => {
        const swapped = fallbackText(run.models[id]);
        return swapped && <p key={id} className="swapped">{swapped}</p>;
      })}
      {done && (
        <div role="status">
          <p className="result">{note || '做好了。'}</p>
          <p className="by">版本 {run.resultVersion} · 用时 {seconds(total(run))}</p>
          {latest && <p className="by">可以直接用，记的数据会自动保存。</p>}
        </div>
      )}
      <div className="progress" data-active={!!activeStep}>
        {activeStep && (
          <>
            <div className="steps">
              <strong role="status">{current}</strong>
              {live && (live.thinking || !run.kind) && <span>{live.thinking && '正在思考 '}<Elapsed since={live.startedAt} /></span>}
            </div>
            {live && run.kind === 'build' && (
              <p className="spent">已用 <Elapsed since={live.began} />，{modeOf(run.mode).label}模式做一个{modeOf(run.mode).time}</p>
            )}
          </>
        )}
        {(run.kind === 'build' || ended) && (
          <details className="process">
            <summary>制作步骤</summary>
            <ol>
              {steps.map(({ id, name }) => {
                const state = stateOf(run, id, steps);
                const use = run.models[id];
                const time = run.timings[id];
                return (
                  <li key={id} data-state={state}>
                    <span>{id === 'repair' ? '自动修复' : name}</span>
                    <span>{use && MODEL_LABEL[use.model]}</span>
                    <span>{state === 'active' ? '进行中' : state === 'failed' ? '失败'
                      : state === 'waiting' ? '等待' : time !== undefined ? seconds(time) : '完成'}</span>
                  </li>
                );
              })}
            </ol>
          </details>
        )}
        {run.plan && (
          <details className="plan">
            <summary>功能清单 · {run.plan.features.length} 项</summary>
            <ul>
              {run.plan.features.map((f) => (
                <li key={f}>{f}{previous && !previous.includes(f) && <mark>有改动</mark>}</li>
              ))}
            </ul>
          </details>
        )}
        {run.plan && run.plan.dropped.length > 0 && (
          <p className="dropped">这次没做　{run.plan.dropped.join('、')}</p>
        )}
      </div>
      {ended && (
        <div className="failure" role="alert">
          <p>{run.error}</p>
          {run.baseVersion > 0 && <p>右边还是版本 {run.baseVersion}，没有变。</p>}
          {latest && run.retriesLeft > 0 && <button type="button" className="button" onClick={onRetry} disabled={busy}>重试</button>}
          {latest && run.retryOf && run.retriesLeft === 0 && <p>已经重试过几次了，换个说法重新提一次要求。</p>}
        </div>
      )}
    </article>
  );
}
