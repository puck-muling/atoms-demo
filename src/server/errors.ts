import 'server-only';

/** 可以直接给用户看的错误。 */
export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** 没料到的错误只记类型和代码位置。报错原文里可能带着用户写的内容，不记。 */
export function logError(where: string, error: unknown): void {
  const e = error instanceof Error ? error : null;
  const code = e && 'code' in e ? String(e.code) : undefined;
  const at = e?.stack?.split('\n').filter((l) => /^\s+at /.test(l)).slice(0, 4).map((l) => l.trim());
  console.error(JSON.stringify({ at: new Date().toISOString(), where, type: e?.name ?? typeof error, code, stack: at }));
}
