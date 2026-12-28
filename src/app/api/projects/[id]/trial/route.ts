import { TRIAL_FAILURES, type TrialFailure } from '@/lib/types';
import { HttpError } from '@/server/errors';
import { finishTrial } from '@/server/harness';
import { handle, readJson } from '@/server/http';

type Ctx = { params: Promise<{ id: string }> };

export const POST = (req: Request, { params }: Ctx) => handle(req, async (who) => {
  const { id } = await params;
  const { runId, ok, kind, error } = await readJson(req);
  if (ok === true) return Response.json(finishTrial(id, who, String(runId), { ok }));
  if (ok !== false || !TRIAL_FAILURES.includes(kind as TrialFailure)) throw new HttpError(400, '试运行结果的格式不对。');
  return Response.json(finishTrial(id, who, String(runId), {
    ok, kind: kind as TrialFailure, error: typeof error === 'string' && error ? error : '试运行没有通过。',
  }));
});
