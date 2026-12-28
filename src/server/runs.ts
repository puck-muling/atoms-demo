import type { RunStage } from '../lib/types.ts';

export const INTERRUPTED = '生成被中断了。';

export const BUSY: RunStage[] = ['queued', 'planning', 'planned', 'coding', 'trial', 'repairing'];
/** 多久没有动静就认定页面已经关掉，让出名额。写代码和自动修复时每段输出都会刷新时间。 */
const STALE_MS: Partial<Record<RunStage, number>> = {
  queued: 30_000, planning: 45_000, planned: 20_000, coding: 45_000, repairing: 45_000, trial: 20_000,
};
type Clocked = { stage: RunStage; touchedAt: number };

export const isStale = (run: Clocked) => Date.now() - run.touchedAt > (STALE_MS[run.stage] ?? Infinity);
export const isActive = (run: Clocked) => BUSY.includes(run.stage) && !isStale(run);
