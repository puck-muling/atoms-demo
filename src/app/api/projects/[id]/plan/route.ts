import { DEFAULT_MODE, isMode } from '@/lib/modes';
import { HttpError } from '@/server/errors';
import { runPlan } from '@/server/harness';
import { handle, readJson, streamEvents } from '@/server/http';

type Ctx = { params: Promise<{ id: string }> };

export const POST = (req: Request, { params }: Ctx) => handle(req, async (who) => {
  const { id } = await params;
  const body = await readJson(req);
  const { runId, retryOf, prompt } = body;
  if (typeof runId !== 'string' || !/^[\w-]{8,64}$/.test(runId)) throw new HttpError(400, '缺少任务编号。');
  return streamEvents(req, (emit, signal) => runPlan(id, who, {
    runId, prompt,
    retryOf: typeof retryOf === 'string' ? retryOf : undefined,
    mode: isMode(body.mode) ? body.mode : DEFAULT_MODE,
  }, emit, signal));
});
