import 'server-only';
import { store, type Charge, type Run } from './store.ts';

/** 服务商那边的结果：做成了、明确没做成（没花钱）、说不清。 */
export type Sent<T> =
  | { state: 'ok'; result: T; units?: number }
  | { state: 'failed'; reason: string }
  | { state: 'unknown'; reason: string };
export type Paid<T> = Sent<T> | { state: 'refused'; reason: string };

/** 正在等结果的请求。页面断开、任务中断都不影响它，重试时接着等同一个。 */
const holder = globalThis as unknown as { __inflight?: Map<string, Promise<Sent<unknown>>> };
const inflight = () => (holder.__inflight ??= new Map());

const NAMES = { image: '生图', search: '搜索' } as const;

/**
 * 所有会花钱的工具都从这里走：先查账，再扣次数、登记，最后才提交。
 * 账跟着最初的那次任务，重试、断线、服务重启都查得到。结果不明的不重发。
 */
export async function pay<T>(input: {
  run: Run;
  kind: Charge['kind'];
  /** 同一次任务里，这个相同就是同一件事。 */
  request: string;
  max: number;
  /** 扣当天的次数，用完了返回原因。 */
  charge: () => string | null;
  send: () => Promise<Sent<T>>;
  /** 把账上存的文字读回来。 */
  read: (raw: string) => T | null;
}): Promise<Paid<T>> {
  const { run, kind, request } = input;
  const db = store();
  const rows = db.chargesOf(run.root, kind);
  const same = rows.findLast((r) => r.request === request && r.state !== 'failed');
  if (same?.state === 'ok' && same.result) {
    const result = input.read(same.result);
    if (result) return { state: 'ok', result, units: 0 };
  }
  const waiting = same && inflight().get(same.id);
  if (waiting) return await waiting as Sent<T>;
  if (rows.some((r) => r.state === 'unknown' || (r.state === 'submitted' && !inflight().has(r.id)))) {
    return { state: 'refused', reason: `这次任务之前有一次${NAMES[kind]}结果不明，为了不重复收费，不再${NAMES[kind]}。` };
  }
  // 没做成的不占名额，但也不能一直试下去。
  if (rows.filter((r) => r.state !== 'failed').length >= input.max || rows.length >= input.max * 2) {
    return { state: 'refused', reason: `一次任务最多${NAMES[kind]} ${input.max} 次，已经用完。` };
  }
  const refused = input.charge();
  if (refused) return { state: 'refused', reason: refused };

  const id = crypto.randomUUID();
  db.addCharge({ id, root: run.root, projectId: run.projectId, kind, request, state: 'pending', units: 1, result: null, at: Date.now() });
  const job = (async (): Promise<Sent<T>> => {
    db.settleCharge(id, 'submitted');
    const sent = await input.send().catch((): Sent<T> => ({ state: 'unknown', reason: `${NAMES[kind]}结果不明。` }));
    store().settleCharge(id, sent.state, sent.state === 'ok' ? { units: sent.units ?? 1, result: JSON.stringify(sent.result) } : {});
    return sent;
  })().finally(() => inflight().delete(id));
  inflight().set(id, job);
  return job;
}

/** 连都没连上，肯定没有提交。别的网络错误都算结果不明。 */
export function neverSent(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : null;
  const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
  return ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'].includes(code);
}
