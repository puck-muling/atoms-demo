'use client';

import { MODEL_LABEL, modeOf } from '@/lib/modes';
import type { ModelUse, RunView, StepId } from '@/lib/types';
import { Elapsed, seconds, Steps, stepsOf } from './Steps';

/** 正在进行的这一步的实时情况。began 是整个任务开始的时间。 */
export type Live = { step: StepId; startedAt: number; began: number; thinking: boolean; note: string; lines: number };

const DOING: Partial<Record<RunView['stage'], string>> = {
  queued: '正在整理需求', planning: '正在整理需求', planned: '准备动手', coding: '正在想下一步',
  repairing: '报错了，正在自动修', trial: '正在试运行',
};
const fallbackText = (use: ModelUse | undefined) =>
  use?.fallback
    ? `${MODEL_LABEL[use.fallback.from]} 没做成（${use.fallback.reason}），已换 ${MODEL_LABEL[use.model]} 接着做。`
    : null;
const total = (run: RunView) => Object.values(run.timings).reduce((sum, ms) => sum + ms, 0);
const day = (at: number) => new Date(at).toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });

/** 回答用到的网页。同一个网址只列一次。 */
function Sources({ run }: { run: RunView }) {
  const found = run.steps.filter((s) => s.kind === 'search' && s.sources.length);
  if (!found.length) return null;
  const seen = new Map(found.flatMap((s) => s.sources).map((s) => [s.url, s]));
  return (
    <p className="sources">来源（{day(found[0].started)}查）：
      {[...seen.values()].slice(0, 6).map((s) => (
        <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer nofollow">{s.title}{s.date && <small> {s.date}</small>}</a>
      ))}
    </p>
  );
}

export function RunCard({ run, live, previous, latest, busy, onRetry, onPick, imageUrl }: {
  run: RunView;
  live: Live | null;
  /** 上一个版本的功能清单，用来标出这次新增或改过的条目。 */
  previous: string[] | null;
  latest: boolean;
  busy: boolean;
  onRetry: () => void;
  /** 点了建议或选项。只填进输入框，由用户自己发送。 */
  onPick: (text: string) => void;
  imageUrl: (id: string) => string;
}) {
  const ended = run.stage === 'failed' || run.stage === 'interrupted';
  const done = run.stage === 'done';
  const doing = DOING[run.stage];
  const steps = stepsOf(run);
  const swapped = (['plan', 'code', 'repair'] as const).map((id) => fallbackText(run.models[id])).filter(Boolean);
  const model = run.models.code ?? run.models.plan;
  const count = `${steps.length} 步，用时 ${seconds(total(run))}${model ? `，${MODEL_LABEL[model.model]}` : ''}`;
  const thread = (
    <Steps run={run} lines={live?.lines ?? 0} imageUrl={imageUrl}
      now={doing ? { text: doing, since: live?.startedAt ?? steps.at(-1)?.started ?? 0, thinking: !!live?.thinking } : null} />
  );
  const swaps = swapped.map((text) => <p key={text} className="swapped">{text}</p>);

  // 回答和反问：查过资料才有步骤，其余直接显示文字。
  if (run.stage === 'replied') {
    return (
      <article className="run" data-kind={run.kind}>
        <p className="ask">{run.prompt}</p>
        {steps.length > 0 && thread}
        <p className="reply">{run.reply}</p>
        <Sources run={run} />
        {latest && run.suggestions.length > 0 && (
          <ul className="picks" aria-label={run.kind === 'ask' ? '选一个，或者自己写' : '接下来可以'}>
            {run.suggestions.map((s) => <li key={s}><button type="button" className="quiet" onClick={() => onPick(s)}>{s}</button></li>)}
          </ul>
        )}
        {latest && run.kind === 'ask' && <p className="by">点一个填进输入框，也可以自己写。</p>}
        {swaps}
        <p className="by">{run.models.plan && MODEL_LABEL[run.models.plan.model]}，{seconds(total(run))}</p>
      </article>
    );
  }

  return (
    <article className="run" data-kind={run.kind}>
      <p className="ask">{run.prompt}</p>
      {run.reply && run.kind !== 'image' && <p className="reply">{run.reply}</p>}
      {/* 制作过程默认展开，做完也留着。 */}
      {doing ? (
        <div className="progress">
          {thread}
          {live && run.kind === 'build' && (
            <p className="spent">已用 <Elapsed since={live.began} />，{modeOf(run.mode).label}模式做一个{modeOf(run.mode).time}</p>
          )}
        </div>
      ) : (steps.length > 0 && (
        <details className="process" open>
          <summary>{count}</summary>
          {thread}
        </details>
      ))}
      {swaps}
      {done && (
        <div role="status">
          {run.kind === 'image' && run.steps.map((s) => s.image && <img key={s.id} className="shot" src={imageUrl(s.image)} alt={`生成的图片 ${s.target}`} />)}
          <p className="result">{live?.note || run.note || '做好了。'}</p>
          {run.kind === 'build' && run.steps.some((s) => s.sources.length > 0) && (
            <details className="looked"><summary>做的时候查过的网页</summary><Sources run={run} /></details>
          )}
          <p className="by">版本 {run.resultVersion}{latest && run.kind === 'build' && '，可以直接用，记的数据会自动保存'}</p>
        </div>
      )}
      {run.plan && run.plan.features.length > 0 && (
        <details className="plan">
          <summary>功能清单，{run.plan.features.length} 项</summary>
          <ul>
            {run.plan.features.map((f) => (
              <li key={f}>{f}{previous && !previous.includes(f) && <mark>有改动</mark>}</li>
            ))}
          </ul>
        </details>
      )}
      {run.plan && run.plan.dropped.length > 0 && (
        <p className="dropped">这次没做：{run.plan.dropped.join('、')}</p>
      )}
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
