import { finishTrial } from '@/server/harness';
import { handle, readJson } from '@/server/http';

type Ctx = { params: Promise<{ id: string }> };

export const POST = (req: Request, { params }: Ctx) => handle(req, async (who) => {
  const { id } = await params;
  const { runId, ok, error } = await readJson(req);
  const result = ok === true
    ? { ok: true as const }
    : { ok: false as const, error: typeof error === 'string' && error ? error : '试运行没有通过。' };
  return Response.json(await finishTrial(id, who, String(runId), result));
});
