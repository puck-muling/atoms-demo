'use client';

import { useEffect, useState } from 'react';
import type { RunView, Step } from '@/lib/types';

export const seconds = (ms: number) => {
  if (ms < 9950) return `${Math.max(0.1, ms / 1000).toFixed(1)} 秒`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
};

export function Elapsed({ since }: { since: number }) {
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

/** 每一步说人话。文件名单独标出来。 */
function describe(s: Step, image: boolean): [text: string, code?: string] {
  const now = s.state === 'active';
  switch (s.kind) {
    case 'plan': return [image ? '想好要画什么' : '想好要做什么'];
    case 'list': return ['看了有哪些文件'];
    case 'read': return ['读了', s.target];
    case 'write': return now ? ['正在写', s.target] : [s.state === 'failed' ? '没写成' : s.created ? '写了' : '重写了', s.target];
    case 'edit': return now ? ['正在改', s.target] : [s.state === 'failed' ? '没改成' : '改了', s.target];
    case 'image': return now ? ['正在画', s.target] : [s.state === 'failed' ? '没画成' : '生成图片', s.target];
    case 'search': return [`${now ? '正在搜' : '搜了'}“${s.target}”`];
    case 'check': return [s.state === 'failed' ? '检查没通过，接着改' : '检查文件和语法，通过'];
    case 'trial': return [s.state === 'failed' ? '试运行没通过' : '试运行，没有报错'];
    case 'summary': return [s.note];
    default: return ['有一步没做成'];
  }
}

/** 第三版以前的任务只记了各步用时，照那份记录显示。 */
function fromTimings(run: RunView): Step[] {
  const blank = { target: '', note: '', added: 0, removed: 0, created: true, image: null, sources: [], started: 0, state: 'done' as const };
  const rows: [Step['kind'], number | undefined, string][] = [['plan', run.timings.plan, ''], ['write', run.timings.code, 'index.html'], ['edit', run.timings.repair, 'index.html'], ['trial', run.timings.trial, '']];
  return rows.flatMap(([kind, ms, target], i) => (ms === undefined ? [] : [{ ...blank, id: -i - 1, kind, ms, target }]));
}
export const stepsOf = (run: RunView) => (run.steps.length ? run.steps : run.kind === 'build' ? fromTimings(run) : []);

/** 一条光丝，每个节点都是真做过的一步。正在做的那一步亮着。 */
export function Steps({ run, now, lines, imageUrl }: {
  run: RunView;
  /** 数据库里还没有对应步骤时，正在忙什么。 */
  now: { text: string; since: number; thinking: boolean } | null;
  /** 正在写的文件写了几行。 */
  lines: number;
  imageUrl: (id: string) => string;
}) {
  const steps = stepsOf(run);
  const active = steps.some((s) => s.state === 'active');
  return (
    <ol className="thread">
      {steps.map((s) => {
        const [text, code] = describe(s, run.kind === 'image');
        return (
          <li key={s.id} data-state={s.state} data-kind={s.kind}>
            <span className="what">
              {text}{code && <> <code>{code}</code></>}
              {s.added > 0 && <ins>+{s.added}</ins>}
              {s.removed > 0 && <del>−{s.removed}</del>}
            </span>
            <span className="took">{s.state === 'active' ? (lines > 0 && s.kind === 'write' ? `已写 ${lines} 行` : <Elapsed since={s.started} />) : s.ms !== null && seconds(s.ms)}</span>
            {s.note && s.kind !== 'summary' && <small>{s.note}</small>}
            {s.image && run.kind !== 'image' && <img src={imageUrl(s.image)} alt={`生成的图片 ${s.target}`} />}
          </li>
        );
      })}
      {now && !active && (
        <li data-state="active" className="steps">
          <strong className="what" role="status">{now.text}</strong>
          <span className="took">{now.thinking && '正在思考 '}<Elapsed since={now.since} /></span>
        </li>
      )}
    </ol>
  );
}
