import { TRIAL_MS, TRIAL_TIMEOUT_MS } from './limits.ts';
import type { FrameMessage } from './sandbox.ts';
import { TRIAL_FAILURES, type CandidateMark, type TrialFailure, type TrialResult } from './types.ts';

/** 校验并收窄试运行上报的失败类型。 */
export function isTrialFailure(value: unknown): value is TrialFailure {
  return typeof value === 'string' && (TRIAL_FAILURES as readonly string[]).includes(value);
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function readMark(v: unknown): CandidateMark | null {
  if (!isRecord(v) || typeof v.id !== 'string' || typeof v.fingerprint !== 'string' || !Number.isSafeInteger(v.round)) return null;
  return { id: v.id, round: v.round as number, fingerprint: v.fingerprint };
}

/** 在接口边界解析并校验试运行上报载荷。candidate 说明试的是哪一份，对不上的结果不算。 */
export function parseTrialInput(raw: unknown): { runId: string; mark: CandidateMark; result: TrialResult } | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.runId !== 'string' || !raw.runId.trim()) return null;
  const runId = raw.runId.trim();
  const mark = readMark(raw.candidate);
  if (!mark) return null;
  if (raw.ok === true) return { runId, mark, result: { ok: true } };
  if (raw.ok !== false || !isTrialFailure(raw.kind)) return null;
  const error = typeof raw.error === 'string' && raw.error ? raw.error : '试运行没有通过。';
  return { runId, mark, result: { ok: false, kind: raw.kind, error } };
}

/** 隔离框里的检查也等 TRIAL_MS 才回报，这里多等一会儿，免得它的坏消息晚到一步。 */
const GRACE_MS = 300;

/**
 * 试运行的裁判。小工具自己说“没问题”只是信号，不能提前结束观察：
 * 观察期间一报错就算失败，时间到了才定结果，定了以后不再改。
 */
export function judgeTrial(settle: (result: TrialResult) => void, observeMs = TRIAL_MS + GRACE_MS, timeoutMs = TRIAL_TIMEOUT_MS) {
  let settled = false;
  let fine = false;
  let observed = false;
  let watch: ReturnType<typeof setTimeout> | undefined;

  const finish = (result: TrialResult) => {
    if (settled) return;
    settled = true;
    clearTimeout(watch);
    clearTimeout(deadline);
    settle(result);
  };
  const pass = () => { if (observed && fine) finish({ ok: true }); };
  const deadline = setTimeout(
    () => finish({ ok: false, kind: 'stuck', error: '网页打开后没有反应，可能卡死了。' }), timeoutMs);

  return {
    /** 从主页面看到隔离框加载完开始计时。这个时间小工具改不了。 */
    loaded() {
      watch ??= setTimeout(() => { observed = true; pass(); }, observeMs);
    },
    message(message: FrameMessage) {
      if (message.kind === 'error') {
        finish({ ok: false, kind: 'runtime', error: `网页运行时报错：${message.message}` });
      } else if (message.kind === 'report') {
        if (message.problem) finish({ ok: false, ...message.problem });
        else { fine = true; pass(); }
      }
    },
  };
}
