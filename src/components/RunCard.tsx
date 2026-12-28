'use client';

import { useEffect, useState } from 'react';
import { MODEL_LABEL } from '@/lib/modes';
import type { ModelUse, RunView, StepId } from '@/lib/types';
import { Tape } from './Tape';

/** 正在进行的这一步的实时情况。 */
export type Live = { step: StepId; startedAt: number; thinking: boolean; note: string; lines: number };

type StepState = 'waiting' | 'active' | 'done' | 'failed';

const STEPS: { id: StepId; name: string }[] = [
  { id: 'plan', name: '规划' },
  { id: 'code', name: '写代码' },
  { id: 'check', name: '检查格式' },
  { id: 'trial', name: '试运行' },
];

function stateOf(run: RunView, step: StepId): StepState {
  if (run.stage === 'done') return 'done';
  const order = STEPS.findIndex((s) => s.id === step);
  const active: Partial<Record<RunView['stage'], StepId>> = {
    queued: 'plan', planning: 'plan', planned: 'code', coding: 'code', trial: 'trial',
  };
  // 失败或中断时，没记下是哪一步，就取第一个没做完的。
  const at = active[run.stage] ?? run.failedStep
    ?? (run.timings.plan === undefined ? 'plan' : run.timings.code === undefined ? 'code' : 'trial');
  const now = STEPS.findIndex((s) => s.id === at);
  if (order < now) return 'done';
  if (order > now) return 'waiting';
  return active[run.stage] ? 'active' : 'failed';
}

const seconds = (ms: number) => `${ms < 9950 ? (ms / 1000).toFixed(1) : Math.round(ms / 1000)} 秒`;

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

export function RunCard({ run, live, previous, latest, busy, onRetry }: {
  run: RunView;
  live: Live | null;
  /** 上一个版本的功能清单，用来标出这次新增或改过的条目。 */
  previous: string[] | null;
  latest: boolean;
  busy: boolean;
  onRetry: () => void;
}) {
  const ended = run.stage === 'failed' || run.stage === 'interrupted';
  const refused = !!run.plan?.unsupported;
  const note = live?.note || run.note;

  return (
    <article className="run">
      <p className="ask">{run.prompt}</p>

      <ol className="steps">
        {STEPS.map(({ id, name }) => {
          const state = stateOf(run, id);
          const use = run.models[id];
          const time = run.timings[id];
          const active = state === 'active';
          const swapped = fallbackText(use);
          return (
            <li key={id} data-step={id} data-state={state}>
              <span className="step-name">{name}</span>
              <span className="step-model">{use && MODEL_LABEL[use.model]}</span>
              <span className="step-time">
                {active && live
                  ? <>{live.thinking && '正在思考 '}<Elapsed since={live.startedAt} /></>
                  : time !== undefined && state !== 'waiting' ? seconds(time) : ''}
              </span>
              {swapped && <p className="swapped">{swapped}</p>}
              {id === 'code' && active && live && live.lines > 0 && (
                <Tape value={live.lines} major={100} pxPerUnit={0.45} label={`已写 ${live.lines} 行`} />
              )}
            </li>
          );
        })}
      </ol>

      {run.plan && !refused && (
        <details className="plan" open={latest}>
          <summary>功能清单，{run.plan.features.length} 条</summary>
          <ul>
            {run.plan.features.map((f) => (
              <li key={f}>{f}{previous && !previous.includes(f) && <mark>有改动</mark>}</li>
            ))}
          </ul>
          {run.plan.dropped.length > 0 && (
            <>
              <h3>这次没做</h3>
              <ul className="dropped">{run.plan.dropped.map((d) => <li key={d}>{d}</li>)}</ul>
            </>
          )}
        </details>
      )}

      {note && !ended && <p className="note">{note}</p>}

      {run.stage === 'done' && <p className="result">版本 {run.resultVersion}，可以试用了</p>}
      {ended && (
        <div className="failure" role="alert">
          <p>{run.error}</p>
          {run.baseVersion > 0 && <p>右边还是版本 {run.baseVersion}，没有变。</p>}
          {latest && !refused && (run.retriesLeft > 0
            ? <button type="button" className="button" onClick={onRetry} disabled={busy}>重试</button>
            : <p>已经重试过几次了，换个说法重新提一次要求。</p>)}
        </div>
      )}
    </article>
  );
}
